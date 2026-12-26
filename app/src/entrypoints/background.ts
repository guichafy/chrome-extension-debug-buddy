import type {
	InterceptionErrorCode,
	Message,
	MessageAction,
	MessageResponse,
	SetTargetTabErrorCode,
} from '@/types/messages';
import type { Protocol } from 'devtools-protocol/types/protocol';
import { ensureContentScriptsInjected } from '@/lib/contentScriptInjection';
import { indexedDBService } from '@/lib/indexedDB';
import { NetworkTimingTracker } from '@/lib/networkTiming';
import { recorder } from '@/lib/session/recorder';
import { RecommendationEngine } from '@/lib/session/recommendations/engine';
import { REGISTRY as RECOMMENDATION_REGISTRY } from '@/lib/session/recommendations/registry';
import type { NetworkRuleEvent } from '@/lib/session/recommendations/types';
import { base64ToArrayBuffer } from '@/lib/session/binaryTransport';
import { parseDbsession } from '@/lib/session/importer';
import { getRecordingDisabled, setRecordingDisabled } from '@/lib/session/recordingPreference';
import { applyBodyPolicy } from '@/lib/session/sessionNetworkAdapter';
import { describeException, toArgPreview } from '@/lib/session/consoleArgs';
import { sessionStore } from '@/lib/session/storage';
import { purgeOldSessions } from '@/lib/session/privacy/autoPurge';
import { redactBody } from '@/lib/session/privacy/bodyRedactor';
import {
	getPrivacyConfig,
	sameCaptureRedaction,
	setPrivacyConfig,
} from '@/lib/session/privacy/config';
import { redactConsoleArgs } from '@/lib/session/privacy/consoleRedactor';
import { redactHeaders } from '@/lib/session/privacy/headerRedactor';
import { truncatePath } from '@/lib/session/privacy/pathTruncator';
import { shouldIgnoreUrl } from '@/lib/session/privacy/urlGate';
import type {
	ConsoleLevel,
	ConsoleStackFrame,
	EnvironmentFingerprint,
	PageDetection,
	Recommendation,
	RedactionConfig,
	RrwebEvent,
	Session,
	SessionEvent,
} from '@/lib/session/types';
import type {
	AppliedType,
	InterceptedResponse,
	RequestModificationSnapshot,
	ResponseModifications,
	Rule,
} from '@/types';
import { diffRequestSnapshots, diffResponseSnapshots } from '@/domain/modificationDiff';
import { EMPTY_SESSION_MARKER, type SessionMarker } from '@/types/sessionMarker';
import {
	base64ToBytes,
	type BodyEncoding,
	type DecodedBody,
	decodeBodyBytes,
	encodeBody,
	getCaptureBodyUnavailableReason,
	getHeaderValue,
	getHttpStatusPhrase,
	getOptionalMimeTypeFromHeaders,
	headersArrayToRecord,
	headersRecordToArray,
	requestHeadersToRecord,
	toCdpResponsePhrase,
} from '@/domain/http';
import { wait } from '@/domain/mockLatency';
import { findMatchingRulesChain, rulesNeedBody } from '@/domain/ruleMatching';
import { findOrphanedRuleIds } from '@/domain/ruleLifecycle';
import { type PlannedAction, processStageChain } from '@/domain/intercepted';
import {
	type AdvancedTransformResult,
	ChainActionError,
	type ChainResult,
	type ExecutionContext,
	executeChain,
	type PendingInterception,
	type QueuedInterception,
	type RequestSnapshot,
	type ResponseSnapshot,
} from '@/lib/interceptionPipeline';
import {
	buildPendingReleaseCommand,
	buildRequestContinueParams,
	buildResponseReleaseCommand,
	pausedRequestOf,
} from '@/lib/cdpRelease';
import { COMPILED_CATALOG } from '@/lib/insights/catalog';
import { extractBackgroundSignals } from '@/lib/insights/bgSignals';
import { mergeHits } from '@/lib/insights/mergeHits';
import { Scorer } from '@/lib/insights/scorer';
import type { CompiledTech, TechHit } from '@/lib/insights/types';

// --- Dispatcher helpers ---

/**
 * Wrap pra handlers async do `chrome.runtime.onMessage`. O Chrome exige
 * `return true` síncrono pra manter o port aberto enquanto a promise resolve;
 * encapsular esse pattern + try/catch padronizado economiza ~85 linhas no
 * dispatcher e evita esquecimentos.
 *
 * Retorna sempre `true` ao chamador (sinaliza resposta async). Em rejeição,
 * envia `{ ok: false, error: String(err) }` — o sender decide se renderiza.
 */
export function runAsyncHandler<T>(
	fn: (message: Message, sender: chrome.runtime.MessageSender) => Promise<T>,
): (
	message: Message,
	sender: chrome.runtime.MessageSender,
	sendResponse: (response: MessageResponse) => void,
) => true {
	return (message, sender, sendResponse) => {
		fn(message, sender)
			.then((result) => sendResponse(result as MessageResponse))
			.catch((err) => sendResponse({ ok: false, error: String(err) }));
		return true;
	};
}

/**
 * Validador genérico pra campos de Message. Retorna o valor quando o type
 * guard passa; senão lança Error — capturado pelo runAsyncHandler e propagado
 * pro sender como `{ ok: false, error }`. Sem fallback silencioso.
 */
export function requireField<T>(
	fieldName: string,
	value: unknown,
	predicate: (v: unknown) => v is T,
	customMessage?: string,
): T {
	if (!predicate(value)) {
		throw new Error(customMessage ?? `${fieldName} obrigatório`);
	}
	return value;
}

type ActionHandler = (
	message: Message,
	sender: chrome.runtime.MessageSender,
	sendResponse: (response: unknown) => void,
) => boolean | undefined;

function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// Global variables
let isDebugging = false;
let attachedTabId: number | null = null;
let rules: Rule[] = [];
let pendingResponses: Record<string, InterceptedResponse> = {}; // Store intercepted responses
// Phase 3 (dual-stage): fila unificada de interceptações pendentes. Cobre
// ambos os stages (Request e Response) — populada pelos appliers
// applyRequestBreakpoint/applyResponseBreakpoint via createPipelineContext.
// Phase 5 substituirá `pendingResponses` por esta fila no consumo da UI.
const pendingInterceptions: Map<string, QueuedInterception> = new Map();
// O que a chain do Request stage fez com uma request que seguiu para a rede.
// O Response stage da mesma `requestId` consome a entry ao persistir. Terminais
// (mock/block) gravam direto no registro e NÃO entram neste map.
interface RequestStageEffects {
	appliedTypes: AppliedType[];
	requestModified?: RequestModificationSnapshot;
	delayMs?: number;
	editedAtRuntime?: true;
}
// O CDP pode ecoar no Response stage a request já editada. Guardamos o
// original só para os diffs e apenas até o desfecho, separado do registro público.
const requestStageEffects = new Map<string, RequestStageEffects & { original?: RequestSnapshot }>();
// Cap defensivo: se uma request alterada no Request stage nunca chegar ao
// Response stage (redirect, abort, falha), a entry é podada por
// Network.loadingFailed; ainda assim limitamos o tamanho para evitar
// crescimento sem limite em sessões longas.
const MAX_REQUEST_STAGE_EFFECTS = 2000;
let allRequests: Record<string, InterceptedResponse> = {}; // Store all requests
// Variáveis globais para rastrear abas
let interceptorTabId: number | null = null;
let targetTabId: number | null = null;
let targetTabTitle = '';
let targetTabUrl = '';
// `targetTabClosed` é true quando a aba alvo foi fechada (pelo usuário, navegador
// ou por descarte) e ainda não foi substituída. Mantemos title/url do último
// estado conhecido para que a UI possa mostrar "Aba indisponível: <título>".
let targetTabClosed = false;

// SessionMarker: dois pontos de tempo que delimitam as janelas "Sessão" e
// "Página atual" exibidas pelo NetworkMetricsBar do header. Persistido em
// chrome.storage.local pra sobreviver ao reload do service worker (MV3).
let sessionMarker: SessionMarker = { ...EMPTY_SESSION_MARKER };

// privacyConfig em cache local. Carregado de chrome.storage.local no boot e
// recarregado em chrome.storage.onChanged. Quando null (boot ainda não
// terminou), os capture sites pulam a redação — best-effort, não falha.
let livePrivacyConfig: RedactionConfig | null = null;

async function reloadPrivacyConfig(): Promise<void> {
	try {
		livePrivacyConfig = await getPrivacyConfig();
	} catch (err) {
		console.warn('[privacy] reloadPrivacyConfig falhou:', err);
	}
}

void reloadPrivacyConfig();

// --- Session Replay — helpers CDP Runtime/Log ---

function mapConsoleApiType(type: Protocol.Runtime.ConsoleAPICalledEvent['type']): ConsoleLevel {
	const map: Record<string, ConsoleLevel> = {
		log: 'log',
		debug: 'debug',
		info: 'info',
		error: 'error',
		warning: 'warn',
		dir: 'dir',
		dirxml: 'dir',
		table: 'table',
		trace: 'trace',
		clear: 'clear',
		startGroup: 'group',
		startGroupCollapsed: 'groupCollapsed',
		endGroup: 'groupEnd',
		assert: 'assert',
		profile: 'log',
		profileEnd: 'log',
		count: 'count',
		timeEnd: 'timeEnd',
	};
	return map[type] ?? 'log';
}

function toStackFrames(
	stack?: Protocol.Runtime.StackTrace,
): { frames: ConsoleStackFrame[] } | undefined {
	if (!stack) return undefined;
	return {
		frames: stack.callFrames.map((f) => ({
			url: f.url,
			lineNumber: f.lineNumber,
			columnNumber: f.columnNumber,
			functionName: f.functionName,
		})),
	};
}

function currentPhaseId(session: Session): string {
	const last = session.detectionPhases[session.detectionPhases.length - 1];
	if (!last) {
		throw new Error(
			`Session ${session.id}: nenhuma DetectionPhase ainda — evento sendo emitido antes da primeira pageDetected`,
		);
	}
	return last.id;
}

function mapLogLevel(level: Protocol.Log.LogEntry['level']): ConsoleLevel {
	if (level === 'error') return 'error';
	if (level === 'warning') return 'warn';
	if (level === 'info') return 'info';
	return 'debug';
}

function mapLogSource(source: Protocol.Log.LogEntry['source']): 'browser' | 'security' {
	return source === 'security' ? 'security' : 'browser';
}

async function handleConsoleAPI(
	session: Session,
	params: Protocol.Runtime.ConsoleAPICalledEvent,
): Promise<void> {
	const event: SessionEvent = {
		type: 'console',
		// CDP timestamp em segundos com fração; multiplicamos por 1 (ms compatível com Date.now da app).
		timestamp: params.timestamp,
		phaseId: currentPhaseId(session),
		source: 'app',
		level: mapConsoleApiType(params.type),
		args: params.args.map(toArgPreview),
		stackTrace: toStackFrames(params.stackTrace),
	};
	if (livePrivacyConfig) {
		event.args = redactConsoleArgs(event.args, livePrivacyConfig);
		if (event.stackTrace && livePrivacyConfig.truncateUserPaths) {
			event.stackTrace.frames = event.stackTrace.frames.map((f) => ({
				...f,
				url: truncatePath(f.url),
			}));
		}
	}
	try {
		await recorder.addEvent(session.id, event);
	} catch (err) {
		console.warn('[session] addEvent console falhou:', err);
	}
}

function redactExceptionMessage(message: string, cfg: RedactionConfig | null): string {
	if (!cfg?.enabled) return message;
	const [redacted] = redactConsoleArgs(
		[{ type: 'string', description: redactBody(message, cfg) }],
		cfg,
	);
	return redacted.description;
}

async function handleExceptionThrown(
	session: Session,
	params: Protocol.Runtime.ExceptionThrownEvent,
): Promise<void> {
	const det = params.exceptionDetails;
	const rawMessage = describeException(det);
	// Phase 6: aplica bodyRedactor na mensagem da exception. Mensagens de erro
	// frequentemente carregam payload sensível ("Error: invalid token eyJ...",
	// "SQLException: SELECT ... password='abc'"). Sem isso, a redaction de
	// network/console deixaria um vazamento via stack-trace error events.
	// `throw` de um objeto traz `chave: valor` como no console, daí o segundo passo.
	const message = redactExceptionMessage(rawMessage, livePrivacyConfig);
	const event: SessionEvent = {
		type: 'error',
		timestamp: params.timestamp,
		phaseId: currentPhaseId(session),
		message,
		stackTrace: toStackFrames(det.stackTrace),
	};
	if (livePrivacyConfig?.truncateUserPaths && event.stackTrace) {
		event.stackTrace.frames = event.stackTrace.frames.map((f) => ({
			...f,
			url: truncatePath(f.url),
		}));
	}
	try {
		await recorder.addEvent(session.id, event);
	} catch (err) {
		console.warn('[session] addEvent error falhou:', err);
	}
}

async function handleLogEntry(
	session: Session,
	params: Protocol.Log.EntryAddedEvent,
): Promise<void> {
	const e = params.entry;
	const event: SessionEvent = {
		type: 'console',
		timestamp: e.timestamp,
		phaseId: currentPhaseId(session),
		source: mapLogSource(e.source),
		level: mapLogLevel(e.level),
		args: [{ type: 'string', description: e.text }],
		stackTrace: toStackFrames(e.stackTrace),
	};
	if (livePrivacyConfig) {
		event.args = redactConsoleArgs(event.args, livePrivacyConfig);
		if (event.stackTrace && livePrivacyConfig.truncateUserPaths) {
			event.stackTrace.frames = event.stackTrace.frames.map((f) => ({
				...f,
				url: truncatePath(f.url),
			}));
		}
	}
	try {
		await recorder.addEvent(session.id, event);
	} catch (err) {
		console.warn('[session] addEvent log falhou:', err);
	}
}

// --- fim helpers CDP Runtime/Log ---

// --- Session Replay — network event helper ---

/**
 * URL gate: domínios em blacklist passam pela rede sem persistência nem
 * emissão de NetworkEvent. Retorna true se a URL deve ser ignorada.
 */
export function applyPrivacyGate(url: string, config: RedactionConfig | null): boolean {
	if (!config) return false;
	return shouldIgnoreUrl(url, config);
}

interface ResponseSnapshotInput {
	url: string;
	method: string;
	status: number;
	statusText: string;
	responseHeaders: Record<string, string>;
	mimeType: string | undefined;
	resourceType: string;
	requestHeaders: Record<string, string>;
	postData: string | undefined;
	body: string | undefined;
	bodyEncoding?: BodyEncoding;
	bodyUnavailableReason: string | undefined;
	timestamp: number;
}

/**
 * Monta o snapshot InterceptedResponse com base nos dados crus do CDP.
 * Função pura — quem chama injeta privacy/persist depois.
 */
export function buildResponseSnapshot(input: ResponseSnapshotInput): InterceptedResponse {
	const requestInfo: InterceptedResponse['request'] = {
		headers: input.requestHeaders,
		...(input.postData !== undefined ? { postData: input.postData } : {}),
	};
	const responseInfo: InterceptedResponse['response'] = {
		headers: input.responseHeaders,
	};

	const out: InterceptedResponse = {
		url: input.url,
		method: input.method,
		status: input.status,
		statusText: input.statusText,
		headers: input.responseHeaders,
		...(input.mimeType !== undefined ? { mimeType: input.mimeType } : {}),
		type: input.resourceType,
		timestamp: input.timestamp,
		request: requestInfo,
		response: responseInfo,
	};
	if (input.body !== undefined) {
		out.body = input.body;
		if (input.bodyEncoding !== undefined) out.bodyEncoding = input.bodyEncoding;
		out.response = { ...responseInfo, body: input.body };
	}
	if (input.bodyUnavailableReason) {
		out.bodyUnavailableReason = input.bodyUnavailableReason;
	}
	return out;
}

// Aplica redação em headers (resposta + requisição) e body de um InterceptedResponse.
// Muta in-place para minimizar custo — a InterceptedResponse já é construída neste
// frame (não há leitor concorrente). Chamado antes de persistRequest e
// emitNetworkEventForSession nos pontos de captura.
function applyPrivacyToInterceptedResponse(resp: InterceptedResponse): void {
	const cfg = livePrivacyConfig;
	if (!cfg || !cfg.enabled) return;
	resp.headers = redactHeaders(resp.headers, cfg);
	if (resp.response?.headers) {
		resp.response.headers = redactHeaders(resp.response.headers, cfg);
	}
	if (resp.request?.headers) {
		resp.request.headers = redactHeaders(resp.request.headers, cfg);
	}
	if (typeof resp.body === 'string') {
		resp.body = redactBody(resp.body, cfg);
	}
	if (typeof resp.response?.body === 'string') {
		resp.response.body = redactBody(resp.response.body, cfg);
	}
	if (typeof resp.request?.postData === 'string') {
		resp.request.postData = redactBody(resp.request.postData, cfg);
	}
	if (resp.requestModified) {
		const { headers, postData } = resp.requestModified;
		resp.requestModified = {
			...resp.requestModified,
			...(headers ? { headers: redactHeaders(headers, cfg) } : {}),
			...(postData !== undefined ? { postData: redactBody(postData, cfg) } : {}),
		};
	}
	if (resp.responseModified) {
		const { headers, body } = resp.responseModified;
		resp.responseModified = {
			...resp.responseModified,
			...(headers ? { headers: redactHeaders(headers, cfg) } : {}),
			...(body !== undefined ? { body: redactBody(body, cfg) } : {}),
		};
	}
}

async function emitNetworkEventForSession(
	tabId: number,
	requestId: string,
	request: InterceptedResponse,
): Promise<void> {
	if (!request.method) {
		console.warn(`[session] NetworkEvent: method ausente para ${requestId}, ignorando`);
		return;
	}

	const session = await recorder.getActiveByTab(tabId);

	// Construímos o NetworkEvent uma vez. phaseId só faz sentido quando há sessão
	// gravada (modo passivo não tem detection phases) — usamos string vazia como
	// marcador "sem fase" no buffer da engine; detectores não dependem de phaseId
	// para detecção, apenas para popular o hit.
	const event: SessionEvent = {
		type: 'network',
		timestamp: request.timestamp,
		phaseId: session ? currentPhaseId(session) : '',
		requestId,
		method: request.method,
		url: request.url,
		status: request.status,
		durationMs: request.duration,
		// Snapshot com body policy: bodies textuais ≤ 64KB são preservados pra
		// inspeção no drawer do Replay; binários e excedentes vão como
		// bodyUnavailableReason explicando por que. Ver applyBodyPolicy.
		// applyPrivacyToInterceptedResponse já rodou em persistRequest.
		request: applyBodyPolicy(request),
	};

	if (session) {
		try {
			await recorder.addEvent(session.id, event);
		} catch (err) {
			console.warn('[session] addEvent network falhou:', err);
		}
	}
}

// --- fim network event helper ---

function broadcastSessionMarker(): void {
	broadcastToUI('sessionMarkerUpdated', { sessionMarker });
}

async function persistSessionMarker(): Promise<void> {
	try {
		await chrome.storage.local.set({ sessionMarker });
	} catch (err) {
		console.error('Erro ao persistir sessionMarker:', err);
	}
}

async function loadSessionMarker(): Promise<void> {
	try {
		const result = (await chrome.storage.local.get(['sessionMarker'])) as {
			sessionMarker?: SessionMarker;
		};
		if (result.sessionMarker) {
			sessionMarker = result.sessionMarker;
		}
	} catch (err) {
		console.error('Erro ao carregar sessionMarker:', err);
	}
}

// Background é a fonte de verdade da persistência. `persistRequest` grava
// no in-memory cache + IndexedDB e broadcasta `newRequest` para a UI; quando
// updates parciais chegam (ex.: duration assíncrono ou aprovação após dialog),
// `patchRequest` mescla, persiste e broadcasta `requestUpdated`. Não dependemos
// mais da UI estar montada para persistir — assim, navegar entre rotas durante
// interceptação não perde dado (era a causa raiz do "request interceptada some
// do histórico" e do issue #4).

// Prioridade de matching: o array `rules` é a ordem oficial de avaliação.
// `findMatchingRuleAction` (em `domain/ruleMatching`) itera nessa mesma
// ordem e devolve a PRIMEIRA regra cuja matcher casa o request — "primeira
// que casa vence". A ordem do array reflete o que o usuário vê e arrasta na
// UI; `chrome.storage.onChanged` reabsorve a nova ordem em tempo real.
// Regras com `enabled === false` ou `action.enabled === false` são puladas
// e não bloqueiam regras subsequentes.

function broadcastToUI(action: string, payload: Record<string, unknown>): void {
	// Side panel (sidepanel.html) e popup não são "tabs" — chrome.tabs.sendMessage
	// só alcança a página de opções carregada como aba normal. Para cobrir todas
	// as extension pages abertas, complementamos com chrome.runtime.sendMessage,
	// que entrega para todas as views da extensão (options + sidepanel + popup).
	if (interceptorTabId !== null) {
		chrome.tabs.sendMessage(interceptorTabId, { action, ...payload }).catch(() => {
			// UI fechada ou navegando — sem problema; o IndexedDB permanece como fonte de verdade.
		});
	}
	chrome.runtime.sendMessage({ action, ...payload }).catch(() => {
		// Sem listener ativo (todas as UIs fechadas) — sem problema.
	});
}

// Cache de top-frame URL por tab. Recommendations regra `mixed-content`
// precisa saber o origin da página principal — invalidamos a cada
// navegação do top frame (tabs.onUpdated com url e Page.frameNavigated).
const topFrameUrlCache = new Map<number, string>();

async function getTopFrameUrl(tabId: number): Promise<string | null> {
	const cached = topFrameUrlCache.get(tabId);
	if (cached !== undefined) return cached;
	try {
		const tab = await chrome.tabs.get(tabId);
		const url = tab.url ?? null;
		if (url) topFrameUrlCache.set(tabId, url);
		return url;
	} catch {
		return null;
	}
}

function invalidateTopFrameUrl(tabId: number): void {
	topFrameUrlCache.delete(tabId);
}

const recommendationEngine = new RecommendationEngine(RECOMMENDATION_REGISTRY);

// Cache de Live Insights por tab. Necessário porque o `SheetContent` (Radix) só
// monta seus filhos quando o drawer abre — broadcasts emitidos antes ficariam
// perdidos. Esse cache funciona como snapshot hidratável (espelha o que a UI
// receberia se estivesse aberta desde o `startDebugging`).
//
// Detecções são agrupadas por host (DNS): durante uma sessão de interceptação
// o usuário pode navegar por vários hosts e queremos preservar o framework/libs
// de cada um, não só do último. Recomendações continuam em lista plana global
// (cap em 50) porque cada Recommendation já carrega o campo `host`.
interface LiveDetectionEntry {
	url: string;
	timestamp: number;
	fingerprint: EnvironmentFingerprint;
	techs: TechHit[]; // NOVO — cumulativo probe + bg signals com implications
}

interface LiveSnapshot {
	// Map preserva ordem de inserção. Re-set bumps host pra "mais recente"
	// (precedido de delete). Serializado como array na ordem mais-recente-primeiro
	// para o wire em `getLiveSnapshot`.
	detectionsByHost: Map<string, LiveDetectionEntry>;
	recommendations: Recommendation[];
}

const LIVE_RECOMMENDATIONS_CAP = 50;
const liveSnapshotByTab = new Map<number, LiveSnapshot>();

// Estado paralelo: per (tabId, host) Scorer instances acumulam signals do
// background-side (handleRequestPaused) e mergeam com techs vindas do probe
// (pageDetected). Lifecycle alinhado com liveSnapshotByTab.
const scorersByTabHost = new Map<number, Map<string, Scorer>>();

const COMPILED_BY_NAME = new Map<string, CompiledTech>(COMPILED_CATALOG.map((t) => [t.name, t]));

function getOrCreateScorer(tabId: number, host: string): Scorer {
	let perHost = scorersByTabHost.get(tabId);
	if (!perHost) {
		perHost = new Map();
		scorersByTabHost.set(tabId, perHost);
	}
	let s = perHost.get(host);
	if (!s) {
		s = new Scorer(COMPILED_CATALOG);
		perHost.set(host, s);
	}
	return s;
}

function clearScorers(tabId: number): void {
	scorersByTabHost.delete(tabId);
}

const dirtyHostsByTab = new Map<number, Set<string>>();
const broadcastTimers = new Map<number, ReturnType<typeof setTimeout>>();
const BROADCAST_DEBOUNCE_MS = 200;

function scheduleBroadcast(tabId: number, host: string): void {
	let dirty = dirtyHostsByTab.get(tabId);
	if (!dirty) {
		dirty = new Set();
		dirtyHostsByTab.set(tabId, dirty);
	}
	dirty.add(host);
	if (broadcastTimers.has(tabId)) return;
	const timer = setTimeout(() => {
		broadcastTimers.delete(tabId);
		flushBroadcast(tabId);
	}, BROADCAST_DEBOUNCE_MS);
	broadcastTimers.set(tabId, timer);
}

function flushBroadcast(tabId: number): void {
	const dirty = dirtyHostsByTab.get(tabId);
	if (!dirty || dirty.size === 0) return;
	const snap = liveSnapshotByTab.get(tabId);
	if (!snap) {
		dirty.clear();
		return;
	}
	const techsUpdates: Array<{ host: string; techs: TechHit[] }> = [];
	for (const host of dirty) {
		const entry = snap.detectionsByHost.get(host);
		if (entry && entry.techs.length > 0) {
			techsUpdates.push({ host, techs: entry.techs });
		}
	}
	dirty.clear();
	if (techsUpdates.length === 0) return;
	broadcastToUI('liveDetection', { tabId, techsUpdates });
}

function getOrInitLiveSnapshot(tabId: number): LiveSnapshot {
	let snap = liveSnapshotByTab.get(tabId);
	if (!snap) {
		snap = { detectionsByHost: new Map(), recommendations: [] };
		liveSnapshotByTab.set(tabId, snap);
	}
	return snap;
}

function makeEmptyFingerprint(): EnvironmentFingerprint {
	return {
		detectedAt: Date.now(),
		isProductionBuild: false,
	};
}

function ingestBgSignalsForRequest(tabId: number, intercepted: InterceptedResponse): void {
	const host = extractHost(intercepted.url);
	if (!host || host === 'unknown') return;
	const sigs = extractBackgroundSignals(intercepted);
	if (sigs.length === 0) return;
	const scorer = getOrCreateScorer(tabId, host);
	scorer.pushSignals(sigs);

	// Merge scorer snapshot com techs já no entry (vindas do probe).
	const snap = getOrInitLiveSnapshot(tabId);
	let entry = snap.detectionsByHost.get(host);
	if (!entry) {
		// Sem pageDetected ainda para este host — placeholder.
		entry = {
			url: `https://${host}/`,
			timestamp: Date.now(),
			fingerprint: makeEmptyFingerprint(),
			techs: [],
		};
		snap.detectionsByHost.set(host, entry);
	}
	entry.techs = mergeHits(entry.techs, scorer.snapshot(), COMPILED_BY_NAME);
	scheduleBroadcast(tabId, host);
}

function extractHost(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return 'unknown';
	}
}

function updateLiveDetection(
	tabId: number,
	entry: Omit<LiveDetectionEntry, 'techs'> & { techs?: TechHit[] },
): void {
	const snap = getOrInitLiveSnapshot(tabId);
	const host = extractHost(entry.url);
	const existing = snap.detectionsByHost.get(host);
	if (existing) snap.detectionsByHost.delete(host);
	snap.detectionsByHost.set(host, {
		url: entry.url,
		timestamp: entry.timestamp,
		fingerprint: entry.fingerprint,
		techs: entry.techs ?? existing?.techs ?? [], // preserva techs já presentes
	});
}

function pushLiveRecommendation(tabId: number, rec: Recommendation): void {
	const snap = getOrInitLiveSnapshot(tabId);
	snap.recommendations.unshift(rec); // newest first
	if (snap.recommendations.length > LIVE_RECOMMENDATIONS_CAP) {
		snap.recommendations.length = LIVE_RECOMMENDATIONS_CAP;
	}
}

function clearLiveSnapshot(tabId: number): void {
	liveSnapshotByTab.delete(tabId);
	clearScorers(tabId);
	const t = broadcastTimers.get(tabId);
	if (t) {
		clearTimeout(t);
		broadcastTimers.delete(tabId);
	}
	dirtyHostsByTab.delete(tabId);
}

function serializeLiveSnapshot(snap: LiveSnapshot): {
	detections: Array<{
		host: string;
		url: string;
		timestamp: number;
		fingerprint: EnvironmentFingerprint;
		techs?: TechHit[];
	}>;
	recommendations: Recommendation[];
} {
	// Ordem mais-recente-primeiro: Map mantém inserção ascendente; reverter pra
	// o último host visitado aparecer no topo do drawer.
	const detections: Array<{
		host: string;
		url: string;
		timestamp: number;
		fingerprint: EnvironmentFingerprint;
		techs?: TechHit[];
	}> = [];
	for (const [host, entry] of snap.detectionsByHost) {
		detections.unshift({
			host,
			url: entry.url,
			timestamp: entry.timestamp,
			fingerprint: entry.fingerprint,
			techs: entry.techs.length > 0 ? entry.techs : undefined,
		});
	}
	return { detections, recommendations: snap.recommendations };
}

function buildNetworkRuleEvent(
	requestId: string | undefined,
	r: InterceptedResponse,
): NetworkRuleEvent {
	const responseHeaders: Record<string, string> = {};
	for (const [k, v] of Object.entries(r.response?.headers ?? r.headers ?? {})) {
		responseHeaders[k.toLowerCase()] = v;
	}
	const requestHeaders: Record<string, string> = {};
	for (const [k, v] of Object.entries(r.request?.headers ?? {})) {
		requestHeaders[k.toLowerCase()] = v;
	}
	return {
		requestId,
		method: r.method ?? 'GET',
		url: r.url,
		status: r.status,
		requestHeaders,
		responseHeaders,
		mimeType: r.mimeType,
	};
}

// Executa o pipeline de recommendations para uma resposta interceptada no
// pass-through (resposta real do servidor). Não roda em mocks/transforms pra
// evitar recomendar sobre payload sintético.
async function runRecommendationsForResponse(
	tabId: number,
	networkId: string | undefined,
	requestId: string,
	intercepted: InterceptedResponse,
): Promise<void> {
	try {
		const ruleEv = buildNetworkRuleEvent(networkId ?? requestId, intercepted);
		const ctx = { topFrameUrl: await getTopFrameUrl(tabId) };
		const hits = recommendationEngine.pushResponse(ruleEv, ctx);
		for (const hit of hits) {
			pushLiveRecommendation(tabId, hit);
			broadcastToUI('liveRecommendation', { tabId, recommendation: hit });
			const session = await recorder.getActiveByTab(tabId);
			if (session) {
				await recorder.addRecommendation(session.id, hit);
			}
		}
	} catch (err) {
		console.warn('[recommendations] pushResponse falhou:', err);
	}
}

// Eventos de ciclo de vida da aba alvo precisam alcançar tanto a página de
// opções quanto o side panel. `broadcastToUI` agora cobre os dois caminhos
// (tabs.sendMessage para o interceptor + runtime.sendMessage para sidepanel/popup),
// então este helper só padroniza o payload.
function broadcastTargetTabState(
	action: 'targetTabSelected' | 'targetTabUpdated' | 'targetTabClosed',
): void {
	const payload = {
		tabId: targetTabId,
		tabTitle: targetTabTitle,
		tabUrl: targetTabUrl,
	};
	broadcastToUI(action, payload);
}

// `broadcastToUI` já entrega para options + sidepanel; este helper só
// centraliza o nome da action para os call sites de gravação.
function broadcastRecordingState(payload: {
	tabId: number;
	active: boolean;
	sessionId?: string;
}): void {
	broadcastToUI('recordingStateChanged', payload);
}

function persistTargetTabInfo(): void {
	chrome.storage.local.set({
		targetTabInfo: {
			id: targetTabId,
			title: targetTabTitle,
			url: targetTabUrl,
			closed: targetTabClosed,
		},
	});
}

async function persistRequest(requestId: string, request: InterceptedResponse): Promise<void> {
	// Aplica redaction defensiva — todos os caminhos de captura passam por aqui
	// (handleRequestPaused, applyMockResponse, applyTransformResponse, approve).
	// In-place, idempotente — repetir é seguro porque [REDACTED] não casa as regex.
	applyPrivacyToInterceptedResponse(request);
	allRequests[requestId] = request;
	// IMPORTANTE: broadcast ANTES do await IDB. UI precisa de reatividade
	// instantânea — sessions store (que cresce com cada request) cria
	// contenção na conexão IDB compartilhada e atrasa o saveRequest. Sem
	// este reorder, requests aparecem em lote no Command Center.
	// Trade-off: extensão recarregada entre broadcast e save = request fica
	// só em memória (allRequests[id]) e não em IDB. Aceitável — recarga
	// durante debug é raro e o dado em memória já é mostrado ao usuário.
	broadcastToUI('newRequest', { requestId, request });
	try {
		await indexedDBService.saveRequest(requestId, request);
	} catch (err) {
		console.error(`Erro ao salvar requisição ${requestId} no IndexedDB:`, err);
	}
}

async function patchRequest(
	requestId: string,
	updates: Partial<InterceptedResponse>,
): Promise<void> {
	const existing = allRequests[requestId];
	if (!existing) return;
	const merged = { ...existing, ...updates };
	allRequests[requestId] = merged;
	// Mesmo padrão de persistRequest: broadcast ANTES do await IDB pra
	// preservar reatividade no Command Center sob contenção do sessions store.
	broadcastToUI('requestUpdated', { requestId, updates });
	try {
		await indexedDBService.saveRequest(requestId, merged);
	} catch (err) {
		console.error(`Erro ao atualizar requisição ${requestId} no IndexedDB:`, err);
	}

	// Espelhar updates relevantes no snapshot da sessão ativa. Necessário porque
	// approve/modify de breakpoint chega DEPOIS do emitNetworkEventForSession —
	// sem este espelhamento, o Replay viewer mostraria forever-pending com body
	// original. Cobre também duration assíncrono (NetworkTimingTracker callback).
	// Roda detached do main flow (não bloqueia a resposta UI), e é idempotente.
	if (attachedTabId !== null) {
		const tabId = attachedTabId;
		(async () => {
			try {
				const session = await recorder.getActiveByTab(tabId);
				if (!session) return;
				await recorder.patchNetworkEventRequest(session.id, requestId, updates);
			} catch (err) {
				console.warn('[session] patchNetworkEventRequest falhou:', err);
			}
		})();
	}
}

// Coalesce timing updates (duration + networkTiming chegam quase juntos via
// callbacks separados). Um único patchRequest ao final reduz pela metade os
// IDB writes do requests store + os espelhamentos em session.
const TIMING_FLUSH_DEBOUNCE_MS = 50;
const pendingTimingPatches = new Map<string, Partial<InterceptedResponse>>();
const pendingTimingTimers = new Map<string, ReturnType<typeof setTimeout>>();

function scheduleTimingFlush(requestId: string): void {
	const existing = pendingTimingTimers.get(requestId);
	if (existing) clearTimeout(existing);
	const timer = setTimeout(() => {
		const updates = pendingTimingPatches.get(requestId);
		pendingTimingPatches.delete(requestId);
		pendingTimingTimers.delete(requestId);
		if (updates && Object.keys(updates).length > 0) {
			void patchRequest(requestId, updates);
		}
	}, TIMING_FLUSH_DEBOUNCE_MS);
	pendingTimingTimers.set(requestId, timer);
}

const timingTracker = new NetworkTimingTracker(
	(fetchRequestId, duration) => {
		const prev = pendingTimingPatches.get(fetchRequestId) ?? {};
		pendingTimingPatches.set(fetchRequestId, {
			...prev,
			duration,
			durationSource: 'network',
		});
		scheduleTimingFlush(fetchRequestId);
	},
	(fetchRequestId, networkTiming) => {
		const prev = pendingTimingPatches.get(fetchRequestId) ?? {};
		pendingTimingPatches.set(fetchRequestId, { ...prev, networkTiming });
		scheduleTimingFlush(fetchRequestId);
	},
);

// Initialize when the extension is installed or updated
chrome.runtime.onInstalled.addListener(async (details) => {
	console.log(`[background] onInstalled: ${details.reason}`);
	try {
		const cfg = await getPrivacyConfig();
		if (cfg.autoPurgeEnabled) {
			const deleted = await purgeOldSessions(cfg.autoPurgeRetentionDays);
			console.log(`[debug-buddy] auto-purge (onInstalled): ${deleted} sessões deletadas`);
		}
	} catch (err) {
		console.warn('[debug-buddy] auto-purge (onInstalled) falhou:', err);
	}
});

chrome.runtime.onStartup.addListener(async () => {
	console.log('[background] onStartup');
	try {
		const cfg = await getPrivacyConfig();
		if (cfg.autoPurgeEnabled) {
			const deleted = await purgeOldSessions(cfg.autoPurgeRetentionDays);
			console.log(`[debug-buddy] auto-purge: ${deleted} sessões deletadas`);
		}
	} catch (err) {
		console.warn('[debug-buddy] auto-purge (onStartup) falhou:', err);
	}
});

// Quando uma rule é removida ou desabilitada via UI, eventuais interceptações
// que ela já gerou continuam segurando o request via CDP (Fetch.requestPaused
// foi disparado antes do delete). Sem este saneamento o request fica órfão
// indefinidamente: o usuário pensa que "a rule não desligou" porque o dock e
// o RequestInspector continuam mostrando pending.
//
// Liberamos via Fetch.continueRequest (pass-through) — falha no CDP é logada
// mas não bloqueia, porque o request pode ter expirado antes do saneamento.
async function resolveOrphanedPendings(prevRules: Rule[], nextRules: Rule[]): Promise<void> {
	const orphaned = findOrphanedRuleIds(prevRules, nextRules);
	if (orphaned.size === 0) return;

	const toRelease: string[] = [];
	for (const [requestId, entry] of pendingInterceptions) {
		if (entry.ruleId && orphaned.has(entry.ruleId)) {
			toRelease.push(requestId);
		}
	}
	if (toRelease.length === 0) return;

	for (const requestId of toRelease) {
		try {
			await releasePending(requestId);
		} catch (err) {
			console.warn(
				`[storage.onChanged] liberação falhou para ${requestId} (rule removida/desabilitada): ${getErrorMessage(err)}`,
			);
		}
		pendingInterceptions.delete(requestId);
		delete pendingResponses[requestId];
		await patchRequest(requestId, { isWaiting: false });
	}
	console.log(
		`[storage.onChanged] Liberadas ${toRelease.length} pending interceptions órfãs (${orphaned.size} rule(s) removida(s)/desabilitada(s)).`,
	);
}

// Listener para mudanças no storage (para atualizar regras em tempo real)
chrome.storage.onChanged.addListener((changes, namespace) => {
	if (namespace !== 'local') return;
	if (changes.rules) {
		const prevRules: Rule[] = (changes.rules.oldValue as Rule[] | undefined) ?? [];
		const nextRules: Rule[] = (changes.rules.newValue as Rule[] | undefined) ?? [];
		rules = nextRules;
		console.log(`Regras atualizadas: ${rules.length} regras carregadas`);
		void resolveOrphanedPendings(prevRules, nextRules);
	}
	if (changes.privacyConfig) {
		void reloadPrivacyConfig();
	}
});

// Carregar informações da aba alvo do armazenamento quando o background script é iniciado
chrome.storage.local.get(['targetTabInfo'], async (result) => {
	if (!result.targetTabInfo) return;
	const info = result.targetTabInfo as {
		id: number | null;
		title?: string;
		url?: string;
		closed?: boolean;
	};
	targetTabTitle = info.title || '';
	targetTabUrl = info.url || '';
	console.log('Informações da aba alvo carregadas do armazenamento:', info);

	// Se já estava marcada como fechada, mantemos o estado e não revalidamos.
	if (info.closed === true || typeof info.id !== 'number') {
		targetTabId = null;
		targetTabClosed = info.closed === true;
		return;
	}

	// Revalida com o navegador: o service worker pode ter sido reiniciado
	// enquanto a aba era fechada, e nesse caso `chrome.tabs.onRemoved` não
	// rodou para o nosso listener. Sem essa checagem, a UI mostraria a aba
	// antiga como disponível e `Iniciar Interceptação` falharia mais tarde.
	//
	// Setamos `targetTabId` ANTES do await para que `chrome.tabs.onRemoved`
	// (registrado no top-level deste módulo) consiga detectar fechamento
	// concorrente durante a janela `chrome.tabs.get`. Após o await, checamos
	// se `targetTabClosed` foi flipado durante a espera — se sim, o estado
	// do listener vence e não sobrescrevemos.
	const candidateId = info.id;
	targetTabId = candidateId;
	try {
		const tab = await chrome.tabs.get(candidateId);
		if (targetTabClosed || targetTabId !== candidateId) {
			// `onRemoved` (ou outro evento) já tomou conta do estado; não sobrescreve.
			return;
		}
		if (tab.title) targetTabTitle = tab.title;
		if (tab.url) targetTabUrl = tab.url;
		persistTargetTabInfo();
	} catch {
		console.log(`Aba alvo persistida (id=${candidateId}) não existe mais — marcando como fechada`);
		// Se `onRemoved` já tratou, não duplica trabalho; senão, marca como fechada.
		if (targetTabClosed) return;
		targetTabId = null;
		targetTabClosed = true;
		persistTargetTabInfo();
	}
});

// Restaura o sessionMarker persistido para que a UI veja os números congelados
// da última sessão mesmo após o SW ser reciclado.
loadSessionMarker();

// Support for hot reload during development
if (import.meta.env.MODE !== 'production') {
	console.log('Running in development mode with hot reload support');
}

// Abrir a janela do interceptor quando o usuário clicar no ícone da extensão
chrome.action.onClicked.addListener(() => {
	chrome.tabs.create(
		{
			url: chrome.runtime.getURL('options.html'),
		},
		(tab) => {
			// Guardar o ID da aba do interceptor
			if (tab && tab.id) {
				interceptorTabId = tab.id;
				console.log(`Aba do interceptor criada com ID: ${interceptorTabId}`);
			}
		},
	);
});

// Quando uma aba é fechada, verificar se é a aba do interceptor ou a aba alvo.
chrome.tabs.onRemoved.addListener((tabId) => {
	topFrameUrlCache.delete(tabId);
	clearLiveSnapshot(tabId);

	if (tabId === interceptorTabId) {
		console.log('Aba do interceptor fechada, parando debugging');
		interceptorTabId = null;

		// Parar debugging se estiver ativo
		if (isDebugging && attachedTabId !== null) {
			stopDebugging().catch(console.error);
		}
	}

	if (tabId === targetTabId) {
		console.log(`Aba alvo (id=${tabId}) foi fechada — sinalizando indisponibilidade à UI`);
		targetTabId = null;
		targetTabClosed = true;
		persistTargetTabInfo();
		broadcastTargetTabState('targetTabClosed');
		// `chrome.debugger.onDetach` cuidará de limpar `isDebugging`/`attachedTabId`
		// quando a aba alvo era a que estava com o debugger anexado.
	}
});

// Manter title/url em sincronia conforme o usuário navega na aba alvo.
// Sem isso, o botão de seleção exibe um título/URL congelados da hora do pick.
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
	// Invalida o cache de top-frame URL (usado pela recomendação mixed-content)
	// a cada troca de URL, em qualquer tab — inclui navegações feitas enquanto
	// o debugger não estava anexado.
	if (changeInfo.url) invalidateTopFrameUrl(tabId);
	if (tabId !== targetTabId) return;

	let changed = false;
	const nextUrl = changeInfo.url ?? (tab.url && tab.url !== targetTabUrl ? tab.url : undefined);
	if (nextUrl && nextUrl !== targetTabUrl) {
		targetTabUrl = nextUrl;
		changed = true;
	}

	const nextTitle =
		changeInfo.title ?? (tab.title && tab.title !== targetTabTitle ? tab.title : undefined);
	if (nextTitle && nextTitle !== targetTabTitle) {
		targetTabTitle = nextTitle;
		changed = true;
	}

	if (changed) {
		persistTargetTabInfo();
		broadcastTargetTabState('targetTabUpdated');
	}
});

// Re-detecção em navegação real (cross-document) do main frame da tab analisada.
// Disparado por `Page.frameNavigated` do CDP (ver debuggerEventListener) — só
// existe enquanto o debugger está anexado, que é exatamente quando há análise e
// gravação ativas. Navegações same-document (pushState) chegam via probe
// (`patchHistoryForSpaRouting`), não por aqui. Substitui o antigo listener de
// chrome.webNavigation.onCommitted, eliminando a permissão `webNavigation`.
// O probe já foi re-injetado pelo content_script via document_start; o
// sendMessage apenas dispara o início do scan.
// Navegação cross-document do main frame invalida qualquer pending do documento
// anterior: o Chrome descarta as requests pausadas antigas e a UI não deve
// mostrar fantasmas.
function clearPendingRequestsOnNavigation(): void {
	const pendingIds = new Set<string>([
		...Object.keys(pendingResponses),
		...pendingInterceptions.keys(),
	]);
	requestStageEffects.clear();
	for (const requestId of pendingIds) dropDeadPending(requestId);
}

// Tira da fila uma pendência que o Chrome já descartou (página cancelou a
// request, navegou ou fechou o frame) e registra que ela nunca foi liberada.
function dropDeadPending(requestId: string): void {
	closePendingWithError(requestId, ENDED_BY_PAGE);
}

// Encerra uma pendência que não terá resposta. No Request stage este é o fim da
// request: como não haverá Response stage, o evento da sessão sai daqui.
function closePendingWithError(requestId: string, captureError: string): void {
	const stage = pendingInterceptions.get(requestId)?.stage;
	pendingInterceptions.delete(requestId);
	delete pendingResponses[requestId];
	requestStageEffects.delete(requestId);
	void patchRequest(requestId, { isWaiting: false, captureError }).catch((err) => {
		console.warn(`[interception] falha ao limpar pending ${requestId}:`, err);
	});
	const record = allRequests[requestId];
	if (stage === 'request' && record && attachedTabId !== null) {
		emitNetworkEventForSession(attachedTabId, requestId, record).catch((err) => {
			console.warn(`[session] evento de ${requestId} encerrada na pausa falhou:`, err);
		});
	}
}

// Fim da análise com a request ainda pausada: ela segue viagem, mas a resposta
// de quem parou antes do envio não será mais vista.
function pendingUpdatesOnStop(requestId: string): Partial<InterceptedResponse> {
	return {
		isWaiting: false,
		...(pendingInterceptions.get(requestId)?.stage === 'request'
			? { bodyUnavailableReason: 'Análise encerrada antes da chegada da resposta.' }
			: {}),
	};
}

const ENDED_BY_PAGE = 'encerrada pela página antes de ser liberada';

function isInterceptionGoneError(error: unknown): boolean {
	return getErrorMessage(error).includes('Invalid InterceptionId');
}

const INTERCEPTION_GONE = {
	success: false,
	errorCode: 'interception_gone' satisfies InterceptionErrorCode,
	error: 'A request não está mais pausada: a página a encerrou ou ela já foi liberada.',
} as const;

// Pendências com um comando de liberação em voo. Sem isso, uma segunda ação sobre
// a mesma request receberia "Invalid InterceptionId" por causa da primeira e a
// registraria como encerrada pela página.
const releasingPending = new Set<string>();

// Envia o comando que libera uma pendência. Se o Chrome não a conhece mais,
// nenhuma nova tentativa funcionaria: ela sai da fila e a UI recebe o motivo.
async function runPendingCommand(
	requestId: string,
	command: () => Promise<unknown>,
): Promise<typeof INTERCEPTION_GONE | null> {
	if (releasingPending.has(requestId)) {
		throw new Error('Esta request já está sendo liberada');
	}
	releasingPending.add(requestId);
	try {
		await command();
		return null;
	} catch (error) {
		if (!isInterceptionGoneError(error)) throw error;
		dropDeadPending(requestId);
		return INTERCEPTION_GONE;
	} finally {
		releasingPending.delete(requestId);
	}
}

async function handleTopFrameNavigation(details: {
	tabId: number;
	url: string;
	timeStamp: number;
}): Promise<void> {
	clearPendingRequestsOnNavigation();
	// Não resetamos `recommendationEngine` nem `liveSnapshotByTab` aqui: o painel
	// Live Insights deve acumular insights de todos os hosts visitados durante a
	// sessão de interceptação. O dedup do engine (ruleId|host|path) já evita
	// duplicatas entre navegações na mesma sessão. Reset acontece em start/stopDebugging.
	const session = await recorder.getActiveByTab(details.tabId);

	// Bug 4: probe deve emitir detection a cada navegação enquanto a tab está
	// sendo interceptada, mesmo sem session de gravação (modo passivo).
	// Taps são instalados pelo probe incondicionalmente — ver C1.
	const interceptingThisTab = isDebugging && attachedTabId === details.tabId;
	if (interceptingThisTab) {
		try {
			await chrome.tabs.sendMessage(details.tabId, {
				action: 'probeStartDetection',
				reason: 'navigation',
			});
		} catch (err) {
			const msg = String(err);
			// Casos esperados: tab fechada entre evento e sendMessage, OR bridge ainda
			// não injetado (race com document_start). Ambos não-actionables.
			if (
				!msg.includes('Could not establish connection') &&
				!msg.includes('The tab was closed') &&
				!msg.includes('No tab with id')
			) {
				console.warn(`[session] probeStartDetection inesperado em tab ${details.tabId}:`, err);
			}
		}
	}

	if (!session) return;

	// 1. Emite RouteChangeEvent para a sessão ativa.
	try {
		const routeEvent: SessionEvent = {
			type: 'route',
			timestamp: details.timeStamp,
			phaseId: currentPhaseId(session),
			url: details.url,
			triggerType: 'navigation',
		};
		await recorder.addEvent(session.id, routeEvent);
	} catch (err) {
		console.warn('[session] addEvent route (frameNavigated) falhou:', err);
	}

	// 3. Re-inicia rrweb no novo documento — content_script é re-injetado pelo Chrome
	// em document_start, mas precisa receber __rrweb_start de novo (probe é idle até
	// receber a mensagem). recordCanvas vem da metadata da sessão ativa.
	try {
		await chrome.tabs.sendMessage(details.tabId, {
			action: '__rrweb_start',
			sessionId: session.id,
			recordCanvas: session.metadata.canvasCaptureEnabled,
			maskTextSelector: livePrivacyConfig?.rrwebMaskTextSelector,
			maskAllInputs: livePrivacyConfig?.rrwebMaskAllInputs,
		});
	} catch (err) {
		const msg = String(err);
		if (
			msg.includes('Could not establish connection') ||
			msg.includes('The tab was closed') ||
			msg.includes('No tab with id')
		) {
			return;
		}
		console.warn(`[session] __rrweb_start em navegação inesperado em tab ${details.tabId}:`, err);
	}
}

// ─── Handlers do dispatcher (um const por action) ────────────────────────────

const handleStartDebugging: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg) => {
		const tabIdToUse = msg.tabId || targetTabId;
		if (!tabIdToUse) {
			return {
				success: false,
				error: 'Nenhuma aba selecionada. Selecione uma aba primeiro.',
			};
		}
		try {
			await startDebugging(tabIdToUse);
			return { success: true };
		} catch (error) {
			console.error('Error starting debugging:', error);
			return { success: false, error: getErrorMessage(error) };
		}
	})(message, sender, sendResponse);
};

const handleStopDebugging: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async () => {
		try {
			await stopDebugging();
			return { success: true };
		} catch (error) {
			console.error('Error stopping debugging:', error);
			return { success: false, error: getErrorMessage(error) };
		}
	})(message, sender, sendResponse);
};

const handleGetDebuggingStatus: ActionHandler = (_message, _sender, sendResponse) => {
	sendResponse({ isDebugging });
	return false; // Indicates we've responded synchronously
};

const handleGetPendingResponses: ActionHandler = (_message, _sender, sendResponse) => {
	sendResponse({ pendingResponses });
	return false; // Indicates we've responded synchronously
};

const handleGetPendingInterceptions: ActionHandler = (_message, _sender, sendResponse) => {
	const entries: Record<string, PendingInterception> = {};
	for (const [requestId, entry] of pendingInterceptions) {
		entries[requestId] = toPendingView(entry);
	}
	sendResponse({ pendingInterceptions: entries });
	return false;
};

const handleGetAllRequests: ActionHandler = (_message, _sender, sendResponse) => {
	sendResponse({ allRequests });
	return false; // Indicates we've responded synchronously
};

const handleGetResponseDetails: ActionHandler = (message, _sender, sendResponse) => {
	const { requestId } = message;
	if (requestId && pendingResponses[requestId]) {
		sendResponse({ success: true, response: pendingResponses[requestId] });
	} else {
		sendResponse({ success: false, error: 'Response not found' });
	}
	return false; // Indicates we've responded synchronously
};

const handleSelectTargetTab: ActionHandler = (_message, _sender, sendResponse) => {
	// Notificar a página principal para abrir o modal de seleção de aba
	if (interceptorTabId) {
		chrome.tabs
			.sendMessage(interceptorTabId, {
				action: 'openSelectTabDialog',
			})
			.catch(() => {
				// Ignora erros se a página principal não estiver aberta
			});
	}
	sendResponse({ success: true });
	return false; // Indicates we've responded synchronously
};

const handleSetTargetTab: ActionHandler = (message, _sender, sendResponse) => {
	// A interceptação continua presa à aba anexada: trocar só o alvo mostraria
	// uma aba na UI enquanto o tráfego e a gravação vêm de outra.
	if (message.tabId && attachedTabId !== null && message.tabId !== attachedTabId) {
		sendResponse({
			success: false,
			errorCode: 'analysis_active' satisfies SetTargetTabErrorCode,
			error: 'A análise está ativa em outra aba. Pare a análise para trocar de aba.',
		});
		return false;
	}

	// Armazenar informações da aba selecionada
	if (message.tabId) {
		targetTabId = message.tabId;
		targetTabTitle = message.tabTitle || '';
		targetTabUrl = message.tabUrl || '';
		targetTabClosed = false;

		persistTargetTabInfo();
		broadcastTargetTabState('targetTabSelected');

		sendResponse({ success: true });
	} else {
		sendResponse({ success: false, error: 'ID da aba não fornecido' });
	}
	return false; // Indicates we've responded synchronously
};

const handleClearAllRequests: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async () => {
		// Durante a transação as novas capturas entram em um mapa separado.
		// Em caso de falha, restaura o histórico sem apagar essas capturas.
		const previous = allRequests;
		const incoming: Record<string, InterceptedResponse> = {};
		allRequests = incoming;
		try {
			if ((await indexedDBService.clearAllRequests()) !== true) {
				throw new Error('IndexedDB did not confirm history deletion');
			}
		} catch (err) {
			if (allRequests === incoming) allRequests = { ...previous, ...incoming };
			return { success: false, error: getErrorMessage(err) };
		}
		// Se ainda estamos debugando, re-anchora a sessão para "agora": o usuário
		// quer ver as próximas requests, não congelar o histórico em branco.
		// Quando não há debug ativo, zera tudo (próximo startDebugging seta novamente).
		if (isDebugging) {
			sessionMarker = {
				sessionStartedAt: Date.now(),
				currentPageUrl: null,
				currentPageNavigatedAt: null,
			};
		} else {
			sessionMarker = { ...EMPTY_SESSION_MARKER };
		}
		persistSessionMarker();
		broadcastSessionMarker();
		return { success: true };
	})(message, sender, sendResponse);
};

const handleGetSessionMarker: ActionHandler = (_message, _sender, sendResponse) => {
	sendResponse({ sessionMarker });
	return false;
};

const handleApproveResponse: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg) => {
		const { requestId, modifications } = msg;

		console.log('background.ts - Received approveResponse message:', JSON.stringify(msg));
		if (modifications && modifications.status !== undefined) {
			console.log(
				`background.ts - Received status code: ${modifications.status}, type: ${typeof modifications.status}`,
			);
		}

		if (!requestId || !pendingResponses[requestId]) {
			return { success: false, error: 'Response not found' };
		}

		if (modifications) {
			// Garantir que o status code seja um número
			if (modifications.status !== undefined) {
				modifications.status = Number(modifications.status);
				console.log(
					`background.ts - Converted status code: ${modifications.status}, type: ${typeof modifications.status}`,
				);
			}
			try {
				await applyResponseModifications(requestId, modifications);
				const pendingResponse = pendingResponses[requestId];
				delete pendingResponses[requestId];
				// Filtra undefined: spread cego do `modifications` poderia apagar
				// `headers`/`body` originais se o usuário só alterou `status`.
				// Marcamos editedAtRuntime para que o histórico distinga
				// "aprovada com modificação" de "aprovada/ignorada passthrough".
				const finalUpdates: Partial<InterceptedResponse> = {
					isWaiting: false,
					editedAtRuntime: true,
				};
				if (modifications.status !== undefined) {
					finalUpdates.status = modifications.status;
					finalUpdates.statusText = getHttpStatusPhrase(modifications.status);
				}
				if (modifications.headers !== undefined) {
					finalUpdates.headers = modifications.headers;
				}
				if (modifications.body !== undefined) finalUpdates.body = modifications.body;
				if (modifications.headers !== undefined || modifications.body !== undefined) {
					const previousResponse = pendingResponse.response;
					const responseHeaders =
						modifications.headers ?? previousResponse?.headers ?? pendingResponse.headers;
					finalUpdates.response = {
						headers: responseHeaders,
						...(modifications.body !== undefined
							? { body: modifications.body }
							: previousResponse?.body !== undefined
								? { body: previousResponse.body }
								: {}),
					};
				}
				patchRequest(requestId, finalUpdates);
				return { success: true };
			} catch (error) {
				console.error('Error applying modifications:', error);
				return { success: false, error: getErrorMessage(error) };
			}
		} else {
			// No modifications, just continue the request (ignoring the response)
			console.log(`Ignoring response for request ${requestId} - continuing without modifications`);
			try {
				await continueRequest(requestId);
				console.log(`Request ${requestId} continued without modifications`);
				delete pendingResponses[requestId];
				patchRequest(requestId, { isWaiting: false });
				return { success: true };
			} catch (error) {
				console.error(`Erro ao ignorar resposta ${requestId}:`, error);
				return { success: false, error: getErrorMessage(error) };
			}
		}
	})(message, sender, sendResponse);
};

const handleApproveResponseWithEdit: ActionHandler = (message, sender, sendResponse) => {
	// Edição one-shot: o usuário ajusta status/headers/body de uma response
	// pausada via EditResponseSheet e devolvemos via Fetch.fulfillRequest.
	// Diferente de approveResponse: não há fallback para continueRequest se
	// fulfill falhar — a edição precisa ser visível como erro na UI.
	return runAsyncHandler(async (msg) => {
		const { requestId, status, headers, body } = msg as {
			requestId?: string;
			status?: number;
			headers?: Record<string, string>;
			body?: string;
		};

		if (!requestId || !pendingResponses[requestId]) {
			return { success: false, error: 'Response not found' };
		}
		if (typeof status !== 'number') {
			return { success: false, error: 'Status code obrigatório para edição one-shot' };
		}
		if (!headers) {
			return { success: false, error: 'Headers obrigatórios para edição one-shot' };
		}
		if (typeof body !== 'string') {
			return { success: false, error: 'Body obrigatório para edição one-shot' };
		}

		try {
			await applyEditedResponse(requestId, { status, headers, body });
			delete pendingResponses[requestId];
			pendingInterceptions.delete(requestId);
			patchRequest(requestId, {
				isWaiting: false,
				editedAtRuntime: true,
				status,
				statusText: getHttpStatusPhrase(status),
				headers,
				body,
				response: { headers, body },
			});
			return { success: true };
		} catch (error) {
			console.error(`Erro ao aplicar edição one-shot em ${requestId}:`, error);
			return { success: false, error: getErrorMessage(error) };
		}
	})(message, sender, sendResponse);
};

// ─── Phase 5: handlers unificados de PendingInterception ──────────────────────
//
// Os três handlers abaixo substituem (a longo prazo) os pares legados
// approveResponse/approveResponseWithEdit/ignoreResponse. Durante a transição
// eles convivem — `approveInterception*` sempre limpa as duas filas (legacy
// `pendingResponses` + nova `pendingInterceptions`) e usa o CDP command correto
// por stage:
//   - Request stage : Fetch.continueRequest (sem args = pass-through; com mods
//                     = url/method/headers/postData)
//   - Response stage: Fetch.continueRequest sem args (pass-through original);
//                     com mods = Fetch.fulfillRequest com status/headers/body
//   - cancel        : Fetch.failRequest com errorReason='Aborted' em ambos
//
// Falhas do CDP propagam — nenhum `try/catch` engole erro silenciosamente.

// Libera uma request pausada sem edição do usuário. O que as ações anteriores ao
// breakpoint modificaram faz parte do estado pausado e é enviado junto.
async function releasePending(requestId: string): Promise<void> {
	const entry = pendingInterceptions.get(requestId);
	if (!entry) {
		await continueRequest(requestId);
		return;
	}
	const { method, params } = buildPendingReleaseCommand(entry);
	await sendDebuggerCommand(method, params);
}

const handleApproveInterception: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg) => {
		const requestId = msg.requestId;
		if (!requestId) {
			return { success: false, error: 'requestId obrigatório' };
		}
		const entry = pendingInterceptions.get(requestId);
		if (!entry) {
			return INTERCEPTION_GONE;
		}

		const gone = await runPendingCommand(requestId, () => releasePending(requestId));
		if (gone) return gone;

		pendingInterceptions.delete(requestId);
		delete pendingResponses[requestId];
		patchRequest(requestId, { isWaiting: false });
		return { success: true };
	})(message, sender, sendResponse);
};

const handleApproveInterceptionWithEdit: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg) => {
		const requestId = msg.requestId;
		if (!requestId) {
			return { success: false, error: 'requestId obrigatório' };
		}
		const entry = pendingInterceptions.get(requestId);
		if (!entry) {
			return INTERCEPTION_GONE;
		}
		const edit = msg.interceptionEdit;
		if (!edit) {
			return { success: false, error: 'interceptionEdit obrigatório' };
		}

		if (entry.stage === 'request') {
			const previous = requestStageEffects.get(requestId);
			if (!previous) throw new Error(`Missing request stage effects for ${requestId}`);
			const paused = pausedRequestOf(entry);
			const edited: RequestSnapshot = {
				url: edit.url ?? paused.url,
				method: edit.method ?? paused.method,
				headers: edit.headers ?? paused.headers,
				postData: edit.postData ?? paused.postData,
			};
			const params = buildRequestContinueParams(requestId, entry.original.request, edited);
			const gone = await runPendingCommand(requestId, () =>
				sendDebuggerCommand('Fetch.continueRequest', params),
			);
			if (gone) return gone;
			// O diff da edição vai com os efeitos da chain: o Response stage o grava já
			// redigido. `request.*` continua sendo o que a página enviou.
			const { requestModified: _beforeEdit, original: _original, ...effects } = previous;
			const requestModified = diffRequestSnapshots(entry.original.request, edited);
			requestStageEffects.set(requestId, {
				...effects,
				...(requestModified ? { requestModified, original: entry.original.request } : {}),
				editedAtRuntime: true,
			});
			pendingInterceptions.delete(requestId);
			delete pendingResponses[requestId];
			patchRequest(requestId, { isWaiting: false, editedAtRuntime: true });
			return { success: true };
		}

		// Response stage: fulfillRequest com status/headers/body.
		const status = edit.status;
		const headers = edit.headers;
		const body = edit.body;
		if (typeof status !== 'number') {
			return { success: false, error: 'status obrigatório em edição de Response stage' };
		}
		if (!headers) {
			return { success: false, error: 'headers obrigatórios em edição de Response stage' };
		}
		if (typeof body !== 'string') {
			return { success: false, error: 'body obrigatório em edição de Response stage' };
		}
		const gone = await runPendingCommand(requestId, () =>
			applyEditedResponse(requestId, { status, headers, body }),
		);
		if (gone) return gone;
		pendingInterceptions.delete(requestId);
		delete pendingResponses[requestId];
		patchRequest(requestId, {
			isWaiting: false,
			editedAtRuntime: true,
			status,
			statusText: getHttpStatusPhrase(status),
			headers,
			body,
			response: { headers, body },
			// O registro passa a refletir a edição: o diff das regras não vale mais.
			responseModified: null,
		});
		return { success: true };
	})(message, sender, sendResponse);
};

const handleCancelInterception: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg) => {
		const requestId = msg.requestId;
		if (!requestId) {
			return { success: false, error: 'requestId obrigatório' };
		}
		const entry = pendingInterceptions.get(requestId);
		if (!entry) {
			return INTERCEPTION_GONE;
		}
		// failRequest aborta o request com erro de rede. Funciona em ambos os
		// stages — pré-envio (request stage) ou após resposta (response stage).
		const gone = await runPendingCommand(requestId, () =>
			sendDebuggerCommand('Fetch.failRequest', { requestId, errorReason: 'Aborted' }),
		);
		if (gone) return gone;
		closePendingWithError(requestId, 'cancelado pelo usuário (failRequest: Aborted)');
		return { success: true };
	})(message, sender, sendResponse);
};

// --- Session Replay — Phase 1a ---

const handleStartRecording: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg) => {
		if (typeof msg.tabId !== 'number') {
			return { ok: false, error: 'tabId ausente' };
		}
		const tabId = msg.tabId;
		// Valida que interceptação está ativa nesta tab antes de iniciar a sessão.
		const targets = await chrome.debugger.getTargets();
		const attached = targets.find((t) => t.tabId === tabId && t.attached);
		if (!attached) {
			return { ok: false, error: 'Análise não está ativa nesta tab' };
		}

		const tab = await chrome.tabs.get(tabId);
		const id = await recorder.startSession({
			tabId,
			initialUrl: tab.url ?? '',
			userAgent: navigator.userAgent,
			viewportSize: { w: tab.width ?? 0, h: tab.height ?? 0 },
			canvasCaptureEnabled: msg.canvasCaptureEnabled ?? false,
		});

		// Ativa Runtime e Log para captura de console/exceptions.
		// Se falhar (debugger detachou entre check e enable), propaga.
		await chrome.debugger.sendCommand({ tabId }, 'Runtime.enable');
		await chrome.debugger.sendCommand({ tabId }, 'Log.enable');

		// Sinaliza o probe daquela tab pra começar a emitir detections.
		// Taps são instalados pelo probe incondicionalmente — ver C1.
		// Se sendMessage falhar (probe não injetado), propaga erro via
		// sendResponse.
		await chrome.tabs.sendMessage(tabId, {
			action: 'probeStartDetection',
			reason: 'initial',
		});

		// Inicia rrweb no content script ISOLATED da tab alvo. Falha aqui propaga
		// erro pro caller (no-fallbacks): sem rrweb a sessão não tem captura visual.
		await chrome.tabs.sendMessage(tabId, {
			action: '__rrweb_start',
			sessionId: id,
			recordCanvas: msg.canvasCaptureEnabled ?? false,
			maskTextSelector: livePrivacyConfig?.rrwebMaskTextSelector,
			maskAllInputs: livePrivacyConfig?.rrwebMaskAllInputs,
		});
		return { ok: true, sessionId: id };
	})(message, sender, sendResponse);
};

const handleStopRecording: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg) => {
		// Lê tabId da session ANTES de stopSession (depois disso, getActiveByTab
		// não retorna mais essa session porque endedAt foi setado).
		const session = await sessionStore.get(msg.sessionId as string);
		await recorder.stopSession(msg.sessionId as string);
		if (session) await stopCaptureInTab(session.tabId);
		return { ok: true };
	})(message, sender, sendResponse);
};

const handlePageDetected: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg, sender) => {
		const tabId = sender?.tab?.id;
		if (tabId === undefined) {
			return { ok: false, reason: 'no tab id in sender' };
		}

		// Broadcast incondicional: o painel Live Insights consome o fingerprint
		// em qualquer modo (com ou sem gravação ativa). A persistência em
		// sessão (bloco abaixo) é independente e só ocorre quando há sessão.
		// Também alimenta o cache `liveSnapshotByTab` pra hidratar a UI quando
		// o usuário abrir o drawer depois (Sheet só monta children no open).
		if (isDebugging && attachedTabId === tabId && msg.payload) {
			// Sub-projeto 3 — merge das techs emitidas pelo probe com o que já está
			// acumulado para este host (do background pipeline da task 5).
			if (msg.payload.techs && msg.payload.techs.length > 0) {
				const host = extractHost(msg.payload.url);
				if (host && host !== 'unknown') {
					const snap = getOrInitLiveSnapshot(tabId);
					let entry = snap.detectionsByHost.get(host);
					if (!entry) {
						entry = {
							url: msg.payload.url,
							timestamp: msg.payload.timestamp ?? Date.now(),
							fingerprint: msg.payload.fingerprint ?? makeEmptyFingerprint(),
							techs: [],
						};
						snap.detectionsByHost.set(host, entry);
					}
					entry.techs = mergeHits(entry.techs, msg.payload.techs, COMPILED_BY_NAME);
					scheduleBroadcast(tabId, host);
				}
			}
			updateLiveDetection(tabId, {
				url: msg.payload.url,
				timestamp: msg.payload.timestamp,
				fingerprint: msg.payload.fingerprint,
			});
			broadcastToUI('liveDetection', { tabId, payload: msg.payload });
		}

		const session = await recorder.getActiveByTab(tabId);
		if (!session) {
			return { ok: false, reason: 'no active session for tab' };
		}
		const detection: PageDetection = {
			url: msg.payload!.url,
			timestamp: msg.payload!.timestamp,
			fingerprint: msg.payload!.fingerprint,
			triggerType: msg.payload!.triggerType,
		};
		await recorder.addPage(session.id, detection);
		// Emite RouteChangeEvent com o mesmo trigger do probe, relendo a sessão
		// para que currentPhaseId retorne a phase recém-criada (ou atualizada).
		const updated = await recorder.getActiveByTab(tabId);
		if (updated) {
			const routeEvent: SessionEvent = {
				type: 'route',
				timestamp: msg.payload!.timestamp,
				phaseId: currentPhaseId(updated),
				url: msg.payload!.url,
				triggerType: msg.payload!.triggerType,
			};
			await recorder.addEvent(updated.id, routeEvent);
		}
		return { ok: true };
	})(message, sender, sendResponse);
};

const handleGetActiveSession: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg) => {
		try {
			const session = await recorder.getActiveByTab(msg.tabId as number);
			return { ok: true, session };
		} catch (err) {
			return { ok: false, session: null, error: String(err) };
		}
	})(message, sender, sendResponse);
};

const handleGetLiveSnapshot: ActionHandler = (message, _sender, sendResponse) => {
	// Hidratação síncrona do drawer Live Insights. SheetContent (Radix) só
	// monta os filhos quando abre, então broadcasts emitidos antes do
	// usuário clicar no botão Activity são perdidos. Esse handler entrega
	// o estado acumulado pelo cache `liveSnapshotByTab` para a UI plotar
	// no mount do `LiveInsightsPanel` antes de registrar o listener.
	try {
		const tabId = requireField('tabId', message.tabId, (v): v is number => typeof v === 'number');
		const snap = liveSnapshotByTab.get(tabId);
		const serialized = snap ? serializeLiveSnapshot(snap) : { detections: [], recommendations: [] };
		sendResponse({ ok: true, liveSnapshot: serialized });
	} catch (err) {
		sendResponse({ ok: false, error: getErrorMessage(err) });
	}
	return false;
};

const handleGetRecordingStatus: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg) => {
		const tabId = msg.tabId as number;
		const pendingStop = await getPendingRecordingStop(tabId);
		if (pendingStop) {
			return { ok: false, active: false, sessionId: pendingStop.id, reason: 'stop_pending' };
		}
		const session = await recorder.getActiveByTab(tabId);
		if (!session) {
			return { ok: true, active: false };
		}
		const status = recorder.getRuntimeStatus(session);
		return {
			ok: true,
			active: true,
			sessionId: session.id,
			...status,
		};
	})(message, sender, sendResponse);
};

const handleDeleteSession: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg) => {
		const sessionId = requireField(
			'sessionId',
			msg.sessionId,
			(v): v is string => typeof v === 'string' && v.length > 0,
		);
		const session = await sessionStore.get(sessionId);
		await recorder.deleteSession(sessionId);
		if (session && (await getPendingRecordingStop(session.tabId))?.id === sessionId) {
			await chrome.storage.local.remove(pendingStopKey(session.tabId));
		}
		// Excluir durante a gravação também a encerra: a página não deve seguir
		// capturando para uma sessão que não existe.
		if (session?.endedAt === null) {
			await stopCaptureInTab(session.tabId);
			broadcastRecordingState({ tabId: session.tabId, active: false, sessionId });
		}
		return { ok: true };
	})(message, sender, sendResponse);
};

const handleImportSession: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg) => {
		// Sem fallback: transporte deve carregar base64. Mensagem mal-formada
		// indica chamador antigo ou bug — falha visível pra UI.
		const data = requireField(
			'data',
			msg.data,
			(v): v is string => typeof v === 'string',
			'importSession: data ausente ou nao e string base64',
		);
		const buf = base64ToArrayBuffer(data);
		const session = await parseDbsession(buf);
		await sessionStore.put(session);
		return { ok: true, sessionId: session.id };
	})(message, sender, sendResponse);
};

const handleRrwebBatch: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg) => {
		const sid = requireField(
			'sessionId',
			msg.sessionId,
			(v): v is string => typeof v === 'string' && v.length > 0,
			'rrwebBatch: sessionId/rrwebEvents inválidos',
		);
		const events = requireField(
			'rrwebEvents',
			msg.rrwebEvents,
			(v): v is RrwebEvent[] => Array.isArray(v),
			'rrwebBatch: sessionId/rrwebEvents inválidos',
		);
		// Validação estrutural rasa: cada item precisa ter o shape mínimo de RrwebEvent.
		// Probe bugado ou remetente externo malicioso poderia enfiar lixo no IDB
		// se o handler só checasse Array.isArray. No-fallbacks: rejeita o batch inteiro.
		const valid = events.every(
			(e): e is RrwebEvent => !!e && typeof e.type === 'number' && typeof e.timestamp === 'number',
		);
		if (!valid) {
			return { ok: false, error: 'rrwebBatch: payload com items inválidos' };
		}
		await recorder.addRrwebEvents(sid, events);
		return { ok: true };
	})(message, sender, sendResponse);
};

// Phase 6 — privacyConfig CRUD + autoPurge on demand.
const handleGetPrivacyConfig: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async () => {
		const cfg = await getPrivacyConfig();
		return { ok: true, privacyConfig: cfg };
	})(message, sender, sendResponse);
};

// Rede e console leem a config a cada evento; o rrweb recebe a máscara ao iniciar.
// Reiniciá-lo faz a nova máscara valer já, como a sessão passa a registrar.
async function applyRedactionChangeToRecording(
	previous: RedactionConfig | null,
	current: RedactionConfig,
): Promise<void> {
	if (attachedTabId === null) return;
	const tabId = attachedTabId;
	const session = await recorder.getActiveByTab(tabId);
	if (!session) return;
	if (
		previous?.rrwebMaskAllInputs !== current.rrwebMaskAllInputs ||
		previous.rrwebMaskTextSelector !== current.rrwebMaskTextSelector
	) {
		try {
			await chrome.tabs.sendMessage(tabId, { action: '__rrweb_stop' });
			await chrome.tabs.sendMessage(tabId, {
				action: '__rrweb_start',
				sessionId: session.id,
				recordCanvas: session.metadata.canvasCaptureEnabled,
				maskTextSelector: current.rrwebMaskTextSelector,
				maskAllInputs: current.rrwebMaskAllInputs,
			});
		} catch (err) {
			console.warn('[privacy] reinício do rrweb com a nova máscara falhou:', err);
		}
	}
	await recorder.addRedactionChange(session.id, current);
}

const handleSetPrivacyConfig: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg) => {
		const config = requireField(
			'config',
			msg.config,
			(v): v is RedactionConfig => v != null && typeof v === 'object',
			'config ausente',
		);
		const previous = livePrivacyConfig;
		await setPrivacyConfig(config);
		await reloadPrivacyConfig();
		if (livePrivacyConfig && !(previous && sameCaptureRedaction(previous, livePrivacyConfig))) {
			await applyRedactionChangeToRecording(previous, livePrivacyConfig);
		}
		return { ok: true };
	})(message, sender, sendResponse);
};

const handlePurgeOldSessions: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async () => {
		const cfg = await getPrivacyConfig();
		const purgedCount = await purgeOldSessions(cfg.autoPurgeRetentionDays);
		return { ok: true, purgedCount };
	})(message, sender, sendResponse);
};

const handleSetRecordingLive: ActionHandler = (message, sender, sendResponse) => {
	return runAsyncHandler(async (msg) => {
		const targetTabId = requireField('tabId', msg.tabId, (v): v is number => typeof v === 'number');
		if (msg.active === true) {
			// Liga gravação live: inicia sessão se interceptação rodando
			// e ainda não há sessão pra essa tab.
			const existing = await recorder.getActiveByTab(targetTabId);
			if (existing) {
				return { ok: true, sessionId: existing.id };
			}
			if (!isDebugging || attachedTabId !== targetTabId) {
				return {
					ok: false,
					error: 'Análise não está ativa nesta tab',
				};
			}
			// Reusa fluxo de auto-start: chama tryAutoStartRecording. Mas essa
			// função respeita recordingDisabled — antes de chamar, garante flag=false.
			await setRecordingDisabled(false);
			// Mesma justificativa de startDebugging: se a interceptação iniciou ANTES
			// da extensão (raro mas possível em dev/reload), content scripts podem
			// não estar injetados. Best-effort — falha é tratada por tryAutoStartRecording.
			try {
				await ensureContentScriptsInjected(targetTabId);
			} catch (err) {
				console.warn('[session] ensureContentScriptsInjected (setRecordingLive) falhou:', err);
			}
			await tryAutoStartRecording(targetTabId);
			const created = await recorder.getActiveByTab(targetTabId);
			return { ok: true, sessionId: created?.id };
		} else {
			// Desliga: stopa sessão ativa (se houver). NÃO detacha debugger.
			const existing = await recorder.getActiveByTab(targetTabId);
			if (!existing) {
				return { ok: true };
			}
			try {
				await chrome.debugger.sendCommand({ tabId: targetTabId }, 'Runtime.disable');
				await chrome.debugger.sendCommand({ tabId: targetTabId }, 'Log.disable');
			} catch {
				// Debugger pode ter sido detached por outro caminho — ignorar.
			}
			try {
				await chrome.tabs.sendMessage(targetTabId, { action: '__rrweb_stop' });
			} catch {
				// Tab pode ter fechado.
			}
			try {
				await chrome.tabs.sendMessage(targetTabId, { action: 'probeIdle' });
			} catch {
				// Tab pode ter fechado.
			}
			await recorder.stopSession(existing.id);
			broadcastRecordingState({
				tabId: targetTabId,
				active: false,
				sessionId: existing.id,
			});
			return { ok: true };
		}
	})(message, sender, sendResponse);
};

const handleAngularHttpTag: ActionHandler = (message, _sender, _sendResponse) => {
	const tag = message.angularHttpTag;
	if (!tag) return false;
	// Match heurístico: mesma URL+method e timestamp do request dentro de
	// 250ms da tag. Sem fallback: se nada casar, log de debug — não tagueamos
	// uma request arbitrária.
	const cutoff = tag.timestampHint - 250;
	const candidates = Object.values(allRequests).filter(
		(req) =>
			req.url === tag.url &&
			req.method === tag.method &&
			typeof req.timestamp === 'number' &&
			req.timestamp >= cutoff &&
			req.timestamp <= tag.timestampHint + 250,
	);
	if (candidates.length === 0) {
		console.debug(
			`[probe] angularHttpTag sem match: ${tag.method} ${tag.url} (timestampHint=${tag.timestampHint})`,
		);
		return false;
	}
	// Pega a candidata com timestamp mais próximo do hint. NOTA: o campo
	// `client` ainda NÃO existe em InterceptedResponse — quando for adicionado
	// ao schema (futura phase), trocar este log por
	// `patchRequest(matched.id ?? key, { client: 'angular-http' })`.
	const matched = candidates.reduce((best, cur) =>
		Math.abs(cur.timestamp - tag.timestampHint) < Math.abs(best.timestamp - tag.timestampHint)
			? cur
			: best,
	);
	console.debug(
		`[probe] angularHttpTag match: ${tag.method} ${tag.url} → request@${matched.timestamp} (client=angular-http; aguardando InterceptedResponse.client)`,
	);
	return false;
};

// ─── Mapa de dispatch ─────────────────────────────────────────────────────────

const messageHandlers: Partial<Record<MessageAction, ActionHandler>> = {
	startDebugging: handleStartDebugging,
	stopDebugging: handleStopDebugging,
	getDebuggingStatus: handleGetDebuggingStatus,
	getPendingResponses: handleGetPendingResponses,
	getPendingInterceptions: handleGetPendingInterceptions,
	getAllRequests: handleGetAllRequests,
	getResponseDetails: handleGetResponseDetails,
	selectTargetTab: handleSelectTargetTab,
	setTargetTab: handleSetTargetTab,
	clearAllRequests: handleClearAllRequests,
	getSessionMarker: handleGetSessionMarker,
	approveResponse: handleApproveResponse,
	approveResponseWithEdit: handleApproveResponseWithEdit,
	approveInterception: handleApproveInterception,
	approveInterceptionWithEdit: handleApproveInterceptionWithEdit,
	cancelInterception: handleCancelInterception,
	startRecording: handleStartRecording,
	stopRecording: handleStopRecording,
	pageDetected: handlePageDetected,
	getActiveSession: handleGetActiveSession,
	getLiveSnapshot: handleGetLiveSnapshot,
	getRecordingStatus: handleGetRecordingStatus,
	deleteSession: handleDeleteSession,
	importSession: handleImportSession,
	rrwebBatch: handleRrwebBatch,
	getPrivacyConfig: handleGetPrivacyConfig,
	setPrivacyConfig: handleSetPrivacyConfig,
	purgeOldSessions: handlePurgeOldSessions,
	setRecordingLive: handleSetRecordingLive,
	angularHttpTag: handleAngularHttpTag,
};

export { messageHandlers };

// Listen for messages from the popup
chrome.runtime.onMessage.addListener(
	(raw: unknown, sender, sendResponse: (response: unknown) => void): boolean | undefined => {
		// Mensagens roteadas para o offscreen document não devem ser tratadas
		// pelo service worker — o offscreen tem seu próprio listener e disputa
		// pelo sendResponse causaria respostas perdidas/duplicadas.
		if (raw && typeof raw === 'object' && (raw as Record<string, unknown>).target === 'offscreen') {
			return false;
		}

		const message = raw as Message;
		if (!message?.action) {
			return false;
		}
		// Reduz ruído nos logs em handlers de polling.
		if (message.action !== 'getDebuggingStatus' && message.action !== 'getPendingResponses') {
			console.log('Received message:', message);
		}
		const handler = messageHandlers[message.action];
		if (!handler) {
			return false;
		}
		const result = handler(message, sender, sendResponse);
		// Handlers podem devolver true (resposta async pendente), false (sync) ou
		// undefined (sync). Repassa ao Chrome — sem coerção que mude semântica.
		return result === undefined ? undefined : result;
	},
);

function sendDebuggerCommand<T = unknown>(
	method: string,
	params?: Record<string, unknown>,
): Promise<T> {
	if (attachedTabId === null) {
		return Promise.reject(new Error('Nenhuma sessão de depuração ativa'));
	}

	const tabId = attachedTabId;
	return new Promise((resolve, reject) => {
		const callback = (result?: unknown) => {
			const lastError = chrome.runtime.lastError;
			if (lastError) {
				reject(new Error(`${method} falhou: ${lastError.message}`));
				return;
			}

			resolve(result as T);
		};

		if (params === undefined) {
			chrome.debugger.sendCommand({ tabId }, method, callback);
		} else {
			chrome.debugger.sendCommand({ tabId }, method, params, callback);
		}
	});
}

async function getDecodedResponseBody(
	requestId: string,
	contentType: string | undefined,
): Promise<DecodedBody> {
	const responseBody = await sendDebuggerCommand<{ body: string; base64Encoded: boolean }>(
		'Fetch.getResponseBody',
		{ requestId },
	);

	if (
		!responseBody ||
		typeof responseBody.body !== 'string' ||
		typeof responseBody.base64Encoded !== 'boolean'
	) {
		throw new Error(`CDP não retornou corpo da resposta para ${requestId}`);
	}

	if (!responseBody.base64Encoded) {
		return { body: responseBody.body, bodyEncoding: 'text' };
	}

	try {
		return decodeBodyBytes(base64ToBytes(responseBody.body), contentType);
	} catch (error) {
		throw new Error(`Erro ao decodificar base64 para ${requestId}: ${getErrorMessage(error)}`);
	}
}

// Edição one-shot: aplica status/headers/body editados pelo usuário via
// EditResponseSheet. Ao contrário de `applyResponseModifications`, NÃO faz
// fallback para `continueRequest` em caso de erro — a regra "no fallbacks" do
// projeto exige que a falha seja propagada para a UI (toast). O corpo só é
// reenviado quando foi de fato alterado (ver `buildResponseFulfillParams`).
async function applyEditedResponse(
	requestId: string,
	edited: { status: number; headers: Record<string, string>; body: string },
): Promise<void> {
	if (!attachedTabId) {
		throw new Error('Nenhuma sessão de depuração ativa');
	}
	// `pendingInterceptions` guarda a resposta como o Chrome a recebeu;
	// `pendingResponses` já passou pela redação e não serve de comparação.
	const entry = pendingInterceptions.get(requestId);
	if (!entry?.response || !entry.original.response) {
		throw new Error('Response not found');
	}

	const { method, params } = buildResponseReleaseCommand(requestId, entry.original.response, {
		...entry.response,
		status: edited.status,
		statusPhrase:
			edited.status === entry.response.status
				? entry.response.statusPhrase
				: getHttpStatusPhrase(edited.status),
		headers: edited.headers,
		body: edited.body,
	});
	await sendDebuggerCommand(method, params);
}

// Apply modifications to a response
async function applyResponseModifications(
	requestId: string,
	modifications: ResponseModifications,
): Promise<boolean> {
	if (!attachedTabId) {
		throw new Error('No active debugging session');
	}

	const pendingResponse = pendingResponses[requestId];
	if (!pendingResponse) {
		throw new Error('Response not found');
	}

	try {
		// Verificar se há alguma modificação (status, headers ou body)
		// Nota: Sempre tratamos como modificação se houver status, headers ou body definidos
		const hasModifications =
			modifications.status !== undefined ||
			modifications.headers !== undefined ||
			modifications.body !== undefined;

		console.log(`Has modifications: ${hasModifications}, status: ${modifications.status}`);

		if (hasModifications) {
			console.log('Modifications detected, attempting to apply changes');

			try {
				// Prepare the modified body in the correct format
				let modifiedBody: string | undefined;

				// Se o body foi modificado, use o novo body
				if (modifications.body !== undefined && modifications.body !== pendingResponse.body) {
					try {
						modifiedBody = encodeBody(modifications.body, pendingResponse.bodyEncoding ?? 'text');
					} catch (e) {
						console.error('Error encoding body to base64:', e);
						throw new Error(`Erro ao codificar corpo modificado para ${requestId}`);
					}
				}

				// Prepare response headers
				let responseHeaders = pendingResponse.response?.headers ?? pendingResponse.headers;
				if (modifications.headers !== undefined) {
					responseHeaders = modifications.headers;
				}

				// Convert headers object to array format required by Fetch API
				const headersArray = headersRecordToArray(responseHeaders);

				// Prepare status code and phrase
				let statusCode = pendingResponse.status;
				let statusPhrase = getHttpStatusPhrase(statusCode, pendingResponse.statusText);

				if (modifications.status !== undefined) {
					console.log(`Original status code: ${statusCode}, type: ${typeof statusCode}`);
					console.log(
						`Modification status code: ${modifications.status}, type: ${typeof modifications.status}`,
					);

					// Garantir que o status code seja um número
					statusCode = Number(modifications.status);
					statusPhrase = getHttpStatusPhrase(statusCode);

					console.log(`Final status code: ${statusCode}, type: ${typeof statusCode}`);
					console.log(`Applying modified status code: ${statusCode} (${statusPhrase})`);
				}

				// Preparar os parâmetros para o comando
				const fulfillParams: {
					requestId: string;
					responseCode: number;
					responsePhrase: string;
					responseHeaders: { name: string; value: string }[];
					body?: string;
				} = {
					requestId,
					responseCode: statusCode,
					responsePhrase: toCdpResponsePhrase(statusPhrase),
					responseHeaders: headersArray,
				};

				if (modifiedBody !== undefined) {
					fulfillParams.body = modifiedBody;
				}

				console.log('Fetch.fulfillRequest params:', JSON.stringify(fulfillParams));

				// Fulfill the request with modified response
				await sendDebuggerCommand('Fetch.fulfillRequest', fulfillParams);

				console.log('Successfully applied modified response');
				return true;
			} catch (modError) {
				console.error('Error modifying response:', modError);
				throw modError;
			}
		} else {
			// No modifications, just continue the request
			await continueRequest(requestId);
			console.log(`Request ${requestId} continued without modifications`);
			return true;
		}
	} catch (error) {
		console.error('Error in applyResponseModifications:', error);
		throw error;
	}
}

// Auto-start de gravação acoplado à interceptação (Bug 1).
//
// Encapsulado em função própria para permitir `return` cedo em caso de falha
// parcial sem afetar o fluxo de `startDebugging` (que precisa retornar `true`
// mesmo quando a gravação não inicia). O `return` aqui sai apenas desta
// função, mantendo a interceptação ativa.
//
// No-fallback: se `Runtime.enable` ou `Log.enable` falham depois de
// `startSession` ter sucesso, fazemos rollback da sessão (stopSession) para
// não vazar uma sessão "fake-ativa" para a UI — sessão sem console/exceptions
// é silenciosamente quebrada e violaria a regra de no-fallbacks.
async function tryAutoStartRecording(tabId: number): Promise<boolean> {
	const recordingDisabled = await getRecordingDisabled();
	if (recordingDisabled) return false;
	const tab = await chrome.tabs.get(tabId);
	const sessionId = await recorder.startSession({
		tabId,
		initialUrl: tab.url ?? '',
		userAgent: navigator.userAgent,
		viewportSize: { w: tab.width ?? 0, h: tab.height ?? 0 },
		// TODO(session): captura de canvas é decisão por-sessão e hoje
		// não há UI para isso após a remoção do dialog. Follow-up: trazer
		// opt-in via menu/settings se houver demanda.
		canvasCaptureEnabled: false,
	});
	// Habilita Runtime/Log para captura de console/exceptions. Falha aqui
	// significa debugger desanexado entre attach e enable — sessão recém-criada
	// não capturaria console nenhum, então fazemos rollback antes de seguir.
	try {
		await chrome.debugger.sendCommand({ tabId }, 'Runtime.enable');
		await chrome.debugger.sendCommand({ tabId }, 'Log.enable');
	} catch (enableErr) {
		console.warn('[session] Runtime/Log.enable falhou apos startSession; rollback:', enableErr);
		try {
			await recorder.stopSession(sessionId);
		} catch (rollbackErr) {
			console.warn('[session] rollback de stopSession falhou:', rollbackErr);
		}
		// Sai sem broadcast — UI nao vai mostrar "Gravando" indevidamente.
		return false;
	}
	// Sinaliza probe e rrweb separadamente — antes uma falha em probe abortava
	// rrweb e ainda retornava true, deixando a sessão sem detection sem trigger
	// do fallback passivo em startDebugging (review issue #1).
	let probeStarted = false;
	try {
		// Taps são instalados pelo probe incondicionalmente — ver C1.
		await chrome.tabs.sendMessage(tabId, {
			action: 'probeStartDetection',
			reason: 'initial',
		});
		probeStarted = true;
	} catch (err) {
		console.warn(
			'[session] probeStartDetection falhou em recording start (content script provavelmente nao injetado):',
			err,
		);
	}
	let rrwebStarted = false;
	try {
		await chrome.tabs.sendMessage(tabId, {
			action: '__rrweb_start',
			sessionId,
			recordCanvas: false,
			maskTextSelector: livePrivacyConfig?.rrwebMaskTextSelector,
			maskAllInputs: livePrivacyConfig?.rrwebMaskAllInputs,
		});
		rrwebStarted = true;
	} catch (err) {
		console.warn('[session] __rrweb_start falhou em recording start:', err);
	}
	// Se NADA iniciou (provavelmente content scripts ausentes), rollback da
	// sessão para nao travar UI em "Gravando" sem captura — e devolver false
	// faz startDebugging cair no fallback passivo (probeStartDetection sem
	// state taps), ainda dando ao usuário Live Insights via Page.frameNavigated.
	if (!probeStarted && !rrwebStarted) {
		try {
			await recorder.stopSession(sessionId);
		} catch (rollbackErr) {
			console.warn('[session] rollback de stopSession falhou:', rollbackErr);
		}
		return false;
	}
	broadcastRecordingState({ tabId, active: true, sessionId });
	return true;
}

// Start debugging
async function startDebugging(specificTabId: number | null = null): Promise<boolean> {
	// Um detach externo ainda pode estar encerrando a gravação anterior.
	if (externalDetachCleanup) await externalDetachCleanup;
	if (isDebugging) {
		await stopDebugging();
	}

	// Get rules from storage
	const result = (await chrome.storage.local.get(['rules'])) as { rules?: Rule[] };
	rules = result.rules || [];

	// Log the loaded rules (even if there are none)
	console.log(`Loaded ${rules.length} rules for interception`);

	// Use o tabId especificado ou tente encontrar uma aba ativa
	let tabId = specificTabId;

	if (!tabId) {
		try {
			// Primeiro, tentamos obter a aba ativa na janela atual
			const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
			if (tabs.length > 0 && tabs[0].id) {
				tabId = tabs[0].id;
			} else {
				// Se não encontrarmos, buscamos qualquer aba ativa
				const allTabs = await chrome.tabs.query({ active: true });
				if (allTabs.length > 0 && allTabs[0].id) {
					tabId = allTabs[0].id;
				} else {
					throw new Error('Nenhuma aba ativa encontrada');
				}
			}
		} catch (error) {
			console.error('Erro ao obter aba ativa:', error);
			throw new Error('Não foi possível determinar a aba para depuração');
		}
	}

	if (!tabId) {
		throw new Error('Não foi possível determinar a aba para depuração');
	}

	// Após falha persistente no auto-stop, conclui a gravação anterior antes
	// de anexar. Nunca mistura os eventos de duas análises na mesma sessão.
	const pendingStop = await getPendingRecordingStop(tabId);
	if (pendingStop) {
		const session = await recorder.getActiveByTab(tabId);
		if (session?.id === pendingStop.id) {
			await recorder.stopSession(session.id, pendingStop.endedAt);
		}
		await chrome.storage.local.remove(pendingStopKey(tabId));
		broadcastRecordingState({ tabId, active: false, sessionId: pendingStop.id });
	}

	console.log(`Tentando anexar à aba ${tabId}`);

	// Attach debugger to the tab
	let attached = false;
	try {
		await chrome.debugger.attach({ tabId }, '1.3');
		attached = true;
		console.log(`Debugger attached to tab ${tabId}`);

		// Reset do SessionMarker: nova sessão começa agora; "Página" zera até a
		// próxima Page.frameNavigated do main frame.
		sessionMarker = {
			sessionStartedAt: Date.now(),
			currentPageUrl: null,
			currentPageNavigatedAt: null,
		};
		await persistSessionMarker();
		broadcastSessionMarker();

		// Habilita Network primeiro para que o requestId seja compartilhado com Fetch
		// e a gente consiga casar timing real de início/fim com a requisição interceptada.
		await chrome.debugger.sendCommand({ tabId }, 'Network.enable');
		console.log('Network domain enabled for timing capture');

		// Habilita Page domain para receber Page.frameNavigated do main frame e
		// resetar a janela "Página atual" do NetworkMetricsBar a cada navegação.
		// Falha aqui não bloqueia a interceptação — a UI apenas vê tab "Página"
		// desabilitada (currentPageNavigatedAt continua null).
		try {
			await chrome.debugger.sendCommand({ tabId }, 'Page.enable');
			console.log('Page domain enabled for navigation tracking');
		} catch (error) {
			console.error('Erro ao habilitar Page domain:', error);
		}

		// Enable Fetch domain for request interception.
		// Dois stages são necessários:
		// - Request: permite aplicar mocks com latência *antes* de a request sair para a rede,
		//   fazendo o Chrome DevTools registrar o delay total na coluna "Time". Mocks sem
		//   latência e requests normais são continuadas imediatamente neste stage.
		// - Response: intercepta todas as respostas para captura, breakpoints e mocks sem latência.
		await chrome.debugger.sendCommand({ tabId }, 'Fetch.enable', {
			patterns: [
				{ urlPattern: '*', requestStage: 'Request' },
				{ urlPattern: '*', requestStage: 'Response' },
			],
		});
		console.log('Fetch domain enabled for request+response interception');

		// Set up event listeners for debugger events
		chrome.debugger.onEvent.addListener(debuggerEventListener);

		// Set global state
		isDebugging = true;
		attachedTabId = tabId;
		pendingResponses = {};
		// Phase 5/7: Maps de pendências dual-stage. Limpar aqui evita que entries
		// órfãs de uma sessão anterior contaminem a nova (ex.: usuário fez stop
		// com breakpoint pendente, reabriu — a UI continuaria mostrando aquela
		// pending mesmo que o CDP já tenha liberado a request no detach).
		pendingInterceptions.clear();
		requestStageEffects.clear();
		timingTracker.reset();
		recommendationEngine.reset();
		// Live Insights: nova sessão = snapshot zerado. Detections/recomendações
		// passam a acumular por host até o próximo startDebugging.
		clearLiveSnapshot(tabId);

		// Garante que probe-main / probe-bridge / rrweb-recorder estão injetados
		// na tab. Necessário porque tabs criadas antes da extensão instalar/atualizar
		// não recebem auto-injection do manifest — sem isso, sendMessage abaixo
		// falha e a sessão de gravação nasce zumbi (sem rrweb events).
		// Não-fatal: se a tab está em URL proibida (chrome://) ou foi fechada,
		// logamos e seguimos — tryAutoStartRecording fará seu próprio rollback.
		try {
			await ensureContentScriptsInjected(tabId);
		} catch (err) {
			console.warn('[session] ensureContentScriptsInjected falhou:', err);
		}

		// --- Acoplamento gravação ↔ interceptação (Bug 1) ---
		// Default: ao iniciar interceptação, iniciamos uma sessão de gravação.
		// Usuário pode desligar via switch "Gravação" da SiteHeader, que persiste
		// `recordingDisabled=true` em chrome.storage.local.
		// Falhas aqui são logadas e ignoradas — a interceptação continua mesmo se
		// gravação não puder começar (ex.: storage corrompido, content script
		// ausente para probe/rrweb).
		let recordingStarted = false;
		try {
			recordingStarted = await tryAutoStartRecording(tabId);
		} catch (err) {
			// Não-fatal: interceptação continua mesmo se gravação falha (ex.: aba
			// sem permissão de probe). Erro é logado para depuração.
			console.warn('[session] auto-start de gravação falhou:', err);
		}

		// Modo passivo (Bug 4): se gravação NÃO auto-iniciou, ainda queremos
		// rodar smart detection per-URL para alimentar Live Insights com
		// contexto de fase e mostrar framework/libs ao usuário em tempo real.
		// Taps são instalados pelo probe incondicionalmente — ver C1.
		if (!recordingStarted) {
			try {
				await chrome.tabs.sendMessage(tabId, {
					action: 'probeStartDetection',
					reason: 'initial',
				});
			} catch (err) {
				const msg = String(err);
				if (
					!msg.includes('Could not establish connection') &&
					!msg.includes('The tab was closed') &&
					!msg.includes('No tab with id')
				) {
					console.warn('[session] probeStartDetection passivo falhou:', err);
				}
			}
		}

		console.log('Debugging started successfully');
		return true;
	} catch (error) {
		console.error('Error attaching debugger:', error);
		if (attached && tabId !== null) {
			try {
				await stopRecordingForTab(tabId);
			} catch (stopErr) {
				console.warn('[session] auto-stop após falha no start falhou:', stopErr);
			}
			try {
				await chrome.debugger.detach({ tabId });
			} catch (detachError) {
				if (!isDebuggerDetachedError(detachError)) {
					console.warn('Falha ao desanexar debugger após erro no start:', detachError);
				}
			}
			cleanupLocalSessionState();
		}
		throw error;
	}
}

let externalDetachCleanup: Promise<void> | null = null;
// Fora do IndexedDB para sobreviver à falha do próprio banco e à reciclagem
// do worker. Nenhum evento ou conteúdo da sessão vai para storage.local.
const pendingStopKey = (tabId: number) => `pendingRecordingStop:${tabId}`;

async function getPendingRecordingStop(tabId: number) {
	const key = pendingStopKey(tabId);
	const value = (await chrome.storage.local.get([key]))[key];
	if (value === undefined) return null;
	if (
		!value ||
		typeof value !== 'object' ||
		!('id' in value) ||
		typeof value.id !== 'string' ||
		!('endedAt' in value) ||
		typeof value.endedAt !== 'number'
	) {
		throw new Error(`Invalid pending recording stop for tab ${tabId}`);
	}
	return { id: value.id, endedAt: value.endedAt };
}

function isDebuggerDetachedError(error: unknown): boolean {
	const message = getErrorMessage(error).toLowerCase();
	return (
		message.includes('debugger is not attached') ||
		message.includes('not attached to the tab') ||
		message.includes('no tab with id') ||
		message.includes('the tab was closed')
	);
}

// Desliga as fontes de eventos de uma gravação: console/exceções via CDP, rrweb e
// probe na página. Cada passo é independente — a aba pode ter fechado e o debugger
// pode ter sido desanexado por outro caminho.
async function stopCaptureInTab(tabId: number): Promise<void> {
	try {
		await chrome.debugger.sendCommand({ tabId }, 'Runtime.disable');
		await chrome.debugger.sendCommand({ tabId }, 'Log.disable');
	} catch {
		// Debugger já desanexado.
	}
	for (const action of ['__rrweb_stop', 'probeIdle']) {
		try {
			await chrome.tabs.sendMessage(tabId, { action });
		} catch {
			// Aba já fechada.
		}
	}
}

// Encerra qualquer sessão de gravação ativa associada à tab. Usado tanto pelo
// stopDebugging (com debugger ainda anexado) quanto pelo detach externo.
// stopSession é idempotente; se a sessão já foi parada (usuário clicou
// "Parar Gravação" sozinho — fluxo legado), o segundo call no-op.
async function stopRecordingForTab(tabId: number): Promise<void> {
	const activeSession = await recorder.getActiveByTab(tabId);
	if (!activeSession) return;
	await stopCaptureInTab(tabId);
	const endedAt = Date.now();
	try {
		await recorder.stopSession(activeSession.id, endedAt);
	} catch (error) {
		// O recorder mantém os eventos em cache se o commit falhar. Repetir o
		// stop idempotente na mesma fila preserva também os eventos sem flush.
		console.warn(`[session] Repetindo encerramento de ${activeSession.id}:`, error);
		try {
			await recorder.stopSession(activeSession.id, endedAt);
		} catch (retryError) {
			await chrome.storage.local.set({
				[pendingStopKey(tabId)]: { id: activeSession.id, endedAt },
			});
			throw retryError;
		}
	}
	broadcastRecordingState({ tabId, active: false, sessionId: activeSession.id });
}

// Reset puro do estado em memória da sessão. Não emite comandos CDP: pode ser
// chamado depois de um detach externo ou de uma falha no meio do stop.
function cleanupLocalSessionState(): void {
	chrome.debugger.onEvent.removeListener(debuggerEventListener);
	isDebugging = false;
	attachedTabId = null;
	pendingResponses = {};
	// Phase 5/7: limpa as filas dual-stage no detach. O loop de release do
	// stopDebugging já chamou `continueRequest` em cada entry; no detach
	// externo o próprio Chrome retoma as requests pausadas.
	pendingInterceptions.clear();
	requestStageEffects.clear();
	// Cancela timers pendentes — qualquer patchRequest após detach cairia em
	// allRequests undefined.
	for (const t of pendingTimingTimers.values()) clearTimeout(t);
	pendingTimingTimers.clear();
	pendingTimingPatches.clear();
	timingTracker.reset();
	allRequests = {};
}

// Stop debugging
async function stopDebugging(): Promise<boolean> {
	if (!isDebugging || attachedTabId === null) {
		if (externalDetachCleanup) await externalDetachCleanup;
		console.log('Not currently debugging');
		return true;
	}

	const tabId = attachedTabId;
	let stopError: unknown = null;

	try {
		// Continue any pending requests before disabling. Cobrimos os dois Maps:
		// `pendingResponses` (response-stage breakpoints legados + entradas
		// duplicadas da fila unificada) e `pendingInterceptions` (request-stage
		// breakpoints — não duplicados em `pendingResponses`). Union via Set evita
		// double-continue do mesmo requestId.
		const pendingRequestIds = new Set<string>([
			...Object.keys(pendingResponses),
			...pendingInterceptions.keys(),
		]);
		for (const requestId of pendingRequestIds) {
			try {
				await releasePending(requestId);
				console.log(`Continued pending request ${requestId} before stopping`);
			} catch (error) {
				if (isDebuggerDetachedError(error)) {
					console.log(`Request ${requestId} já não estava pausada (debugger detached)`);
				} else {
					console.error(`Error continuing request ${requestId}:`, error);
				}
			}
			// A UI precisa parar de mostrar a request como pendente antes de
			// `cleanupLocalSessionState` zerar `allRequests`.
			try {
				await patchRequest(requestId, pendingUpdatesOnStop(requestId));
			} catch (patchError) {
				console.warn(
					`[interception] falha ao marcar ${requestId} como não pendente no stop:`,
					patchError,
				);
			}
		}

		// Disable Fetch domain
		await chrome.debugger.sendCommand({ tabId }, 'Fetch.disable');
		console.log('Fetch domain disabled');

		// Disable Page domain (não bloqueia se já estava desabilitado).
		try {
			await chrome.debugger.sendCommand({ tabId }, 'Page.disable');
		} catch (error) {
			if (!isDebuggerDetachedError(error)) {
				console.error('Erro ao desabilitar Page domain:', error);
			}
		}

		// Disable network tracking
		await chrome.debugger.sendCommand({ tabId }, 'Network.disable');
		console.log('Network tracking disabled');
	} catch (error) {
		if (isDebuggerDetachedError(error)) {
			console.log('Debugger já estava desanexado ao parar:', getErrorMessage(error));
		} else {
			stopError = error;
			console.error('Error stopping debugging:', error);
		}
	} finally {
		// --- Acoplamento gravação ↔ interceptação (Bug 1) ---
		// Encerra qualquer sessão ativa associada à tab antes de detacharmos,
		// mesmo quando um comando CDP falhou no try acima.
		try {
			await stopRecordingForTab(tabId);
		} catch (err) {
			if (stopError === null) stopError = err;
			console.error('[session] auto-stop de gravação falhou:', err);
		}

		// Marca flags antes do detach para que o onDetach disparado pelo nosso
		// próprio detach não dispare o cleanup externo em duplicidade.
		isDebugging = false;
		attachedTabId = null;

		try {
			await chrome.debugger.detach({ tabId });
			console.log(`Debugger detached from tab ${tabId}`);
		} catch (error) {
			if (isDebuggerDetachedError(error)) {
				console.log('Debugger já estava desanexado:', getErrorMessage(error));
			} else {
				if (stopError === null) stopError = error;
				console.error('Error detaching debugger:', error);
			}
		}

		cleanupLocalSessionState();
	}

	if (stopError !== null) throw stopError;
	console.log('Debugging stopped successfully');
	return true;
}

function debuggerEventListener(
	debuggeeId: chrome.debugger.Debuggee,
	message: string,
	params: any,
): void {
	if (debuggeeId.tabId !== attachedTabId) return;

	if (message === 'Page.frameNavigated') {
		const frame = params?.frame;
		// Filtra: só main frame (parentId == null). Iframes têm parentId.
		if (frame && frame.parentId == null && typeof frame.url === 'string') {
			sessionMarker = {
				...sessionMarker,
				currentPageUrl: frame.url,
				currentPageNavigatedAt: Date.now(),
			};
			persistSessionMarker();
			broadcastSessionMarker();
			invalidateTopFrameUrl(debuggeeId.tabId);
			handleTopFrameNavigation({
				tabId: debuggeeId.tabId,
				url: frame.url,
				timeStamp: Date.now(),
			}).catch((err) => {
				console.warn('[session] handleTopFrameNavigation falhou:', err);
			});
		}
		return;
	}

	if (message.startsWith('Network.')) {
		if (message === 'Network.loadingFailed') {
			// Descarta o snapshot de requestModify e eventuais pendências de
			// breakpoint da request que falhou — nenhuma delas poderá ser resolvida.
			const failedFetchRequestId = timingTracker.discardByNetworkId(params?.requestId);
			if (failedFetchRequestId) {
				requestStageEffects.delete(failedFetchRequestId);
				if (
					pendingInterceptions.has(failedFetchRequestId) ||
					Object.hasOwn(pendingResponses, failedFetchRequestId)
				) {
					dropDeadPending(failedFetchRequestId);
				}
			}
		} else {
			timingTracker.handleNetworkEvent(message, params);
		}
		return;
	}

	if (message === 'Fetch.requestPaused') {
		handleRequestPaused(params).catch((error) => {
			console.error('Erro ao processar Fetch.requestPaused:', error);
			const requestId = params?.requestId;
			if (!requestId) return;
			sendDebuggerCommand('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(
				(failError) => {
					console.error('Erro ao sinalizar falha para request pausada:', failError);
				},
			);
		});
		return;
	}

	// Eventos de Session Replay: encaminha para o recorder se há sessão ativa.
	// attachedTabId é garantidamente number aqui: o outer guard (tabId !== attachedTabId)
	// elimina undefined antes deste ponto, mas o TypeScript não infere o narrowing — usamos
	// attachedTabId diretamente, que já é number | null e narrowed pelo outer guard.
	if (
		message === 'Runtime.consoleAPICalled' ||
		message === 'Runtime.exceptionThrown' ||
		message === 'Log.entryAdded'
	) {
		const tabId = debuggeeId.tabId as number;
		recorder.getActiveByTab(tabId).then((session) => {
			if (!session) return;
			if (message === 'Runtime.consoleAPICalled') {
				handleConsoleAPI(session, params as Protocol.Runtime.ConsoleAPICalledEvent).catch((err) => {
					console.warn('[session] handleConsoleAPI falhou:', err);
				});
			} else if (message === 'Runtime.exceptionThrown') {
				handleExceptionThrown(session, params as Protocol.Runtime.ExceptionThrownEvent).catch(
					(err) => {
						console.warn('[session] handleExceptionThrown falhou:', err);
					},
				);
			} else {
				handleLogEntry(session, params as Protocol.Log.EntryAddedEvent).catch((err) => {
					console.warn('[session] handleLogEntry falhou:', err);
				});
			}
		});
	}
}

// Tipos exibidos na coluna "Tipo" a partir das ações que de fato rodaram.
// O histórico mostra um único "breakpoint", sem distinguir o estágio.
function toHistoryAppliedTypes(executed: AppliedType[]): AppliedType[] {
	if (executed.length === 0) return ['proxy'];
	const types = executed.map((type) =>
		type === 'requestBreakpoint' || type === 'responseBreakpoint' ? 'breakpoint' : type,
	);
	return [...new Set<AppliedType>(types)];
}

function totalDelayMs(plan: PlannedAction[]): number | undefined {
	const delays = plan.flatMap(({ action }) =>
		action.type === 'requestDelay' ? [action.timeMs] : [],
	);
	return delays.length > 0 ? delays.reduce((sum, ms) => sum + ms, 0) : undefined;
}

// Contexto injetado nos appliers do pipeline. O breakpoint só é publicado para
// a UI depois que o registro foi persistido (ver `publishPendingInterception`),
// por isso o applier entrega a entry ao caller em vez de enfileirar direto.
function createPipelineContext(
	onBreakpoint: (entry: QueuedInterception) => void,
): ExecutionContext {
	return {
		sendDebuggerCommand: (method, paramsArg) => sendDebuggerCommand(method, paramsArg),
		wait,
		enqueuePendingInterception: onBreakpoint,
		runAdvancedTransform: runAdvancedTransformInOffscreen,
	};
}

// A UI recebe só o estado editável; `original` duplicaria o corpo da resposta
// em cada mensagem e não é usado fora do service worker.
function toPendingView({ original: _original, ...view }: QueuedInterception): PendingInterception {
	return view;
}

function publishPendingInterception(entry: QueuedInterception): void {
	pendingInterceptions.set(entry.requestId, entry);
	// O broadcast carrega a entry inteira pra UI mergear no estado sem precisar
	// de round-trip por `getPendingInterceptions`.
	chrome.runtime
		.sendMessage({
			action: 'newPendingInterception',
			requestId: entry.requestId,
			interception: toPendingView(entry),
		})
		.catch(() => {
			// Sem listener mounted é cenário comum (UI fechada) — não escalamos
			// no console pra manter o ruído baixo.
		});
}

// Rótulo do erro exibido no histórico, conforme a ação que falhou.
function describeChainFailure(error: unknown): string {
	const message = getErrorMessage(error);
	if (!(error instanceof ChainActionError)) return `Falha ao aplicar regra: ${message}`;
	if (error.actionType === 'transform') return `Transform falhou: ${message}`;
	if (error.actionType === 'mock') return `Falha ao aplicar mock: ${message}`;
	if (error.actionType === 'responseModify') return `Falha ao modificar resposta: ${message}`;
	return `Falha ao aplicar regra: ${message}`;
}

// Aborta a request cuja chain falhou e devolve o motivo para o histórico. A
// página encerrar a request ou a análise parar durante um atraso não é defeito
// da regra — e aí não há mais o que abortar.
async function abortFailedChain(requestId: string, error: unknown): Promise<string> {
	if (isInterceptionGoneError(error)) return ENDED_BY_PAGE;
	if (isDebuggerDetachedError(error)) return 'análise encerrada antes de a regra terminar';
	const captureError = describeChainFailure(error);
	console.error(captureError, error);
	try {
		await sendDebuggerCommand('Fetch.failRequest', { requestId, errorReason: 'Failed' });
	} catch (failError) {
		console.error(`Erro ao abortar ${requestId} após falha de regra:`, failError);
		return `${captureError}; falha ao sinalizar erro para o navegador: ${getErrorMessage(failError)}`;
	}
	return captureError;
}

// Helper: builda InterceptedResponse pra terminais do Request stage (mock e
// block) — ambos curto-circuitam a rede, então persistimos aqui (Response
// stage nunca vai ver o requestId).
interface RequestTerminalPersistInput {
	url: string;
	method: string;
	resourceType: string;
	requestHeaders: Record<string, string>;
	postData: string | undefined;
}

export function buildRequestMockResponse(
	input: RequestTerminalPersistInput,
	mock: { status: number; statusPhrase: string; headers: Record<string, string>; body?: string },
	startedAt: number,
	requestModified?: RequestModificationSnapshot,
): InterceptedResponse {
	const mimeType = getOptionalMimeTypeFromHeaders(mock.headers);
	const out: InterceptedResponse = {
		url: input.url,
		method: input.method,
		status: mock.status,
		statusText: mock.statusPhrase,
		headers: mock.headers,
		...(mimeType !== undefined ? { mimeType } : {}),
		type: 'mock',
		timestamp: Date.now(),
		isMocked: true,
		request: {
			headers: input.requestHeaders,
			...(input.postData !== undefined ? { postData: input.postData } : {}),
		},
		response: {
			headers: mock.headers,
			...(mock.body !== undefined ? { body: mock.body } : {}),
		},
		mockLatencyMs: 0,
		appliedTypes: requestModified ? ['requestModify', 'mock'] : ['mock'],
		duration: Date.now() - startedAt,
		durationSource: 'mock',
		...(requestModified ? { requestModified } : {}),
	};
	if (mock.body !== undefined) out.body = mock.body;
	return out;
}

export function buildRequestBlockResponse(
	input: RequestTerminalPersistInput,
	errorReason: string,
	requestModified?: RequestModificationSnapshot,
): InterceptedResponse {
	return {
		url: input.url,
		method: input.method,
		// Sem HTTP status — a conexão nem foi tentada. 0 é o convencional
		// pra "request bloqueado/abortado pré-envio".
		status: 0,
		statusText: errorReason,
		headers: {},
		type: input.resourceType,
		timestamp: Date.now(),
		request: {
			headers: input.requestHeaders,
			...(input.postData !== undefined ? { postData: input.postData } : {}),
		},
		response: { headers: {} },
		captureError: `Bloqueado pela regra (${errorReason}).`,
		appliedTypes: requestModified ? ['requestModify', 'block'] : ['block'],
		...(requestModified ? { requestModified } : {}),
	};
}

// Handle paused request
async function handleRequestPaused(params: any): Promise<void> {
	const {
		requestId,
		request,
		responseStatusCode,
		responseStatusText,
		responseErrorReason,
		responseHeaders,
		resourceType,
		networkId,
	} = params;
	const url = request.url;
	const method = request.method;
	if (!method) {
		throw new Error(`CDP nao informou metodo HTTP para ${requestId}`);
	}
	if (!resourceType) {
		throw new Error(`CDP nao informou resourceType para ${requestId}`);
	}

	// Privacy URL gate: domínios em blacklist passam pela rede sem persistência
	// nem emissão de NetworkEvent — captura zero. networkId fica órfão no tracker
	// (descartamos para liberar memória). Sem fallback: se continueRequest falhar,
	// erro propaga normalmente.
	if (applyPrivacyGate(url, livePrivacyConfig)) {
		timingTracker.discardByNetworkId(networkId);
		await continueRequest(requestId);
		return;
	}

	// Request stage: responseStatusCode é undefined (a request ainda não foi para a rede).
	// Response stage: responseStatusCode é um número OU responseErrorReason veio
	// preenchido (a rede falhou e não há resposta).
	const isResponseStage = typeof responseStatusCode === 'number';

	const requestHeaders = requestHeadersToRecord(request.headers);
	const postData = typeof request.postData === 'string' ? request.postData : undefined;

	if (responseErrorReason) {
		await handleNetworkFailure(
			requestId,
			networkId,
			resourceType,
			{ url, method, headers: requestHeaders, ...(postData !== undefined ? { postData } : {}) },
			responseErrorReason,
		);
		return;
	}

	if (!isResponseStage) {
		// O CDP não expõe o conteúdo de uploads de arquivo: sem corpo, matcher de
		// body não casa. Avisa para que a regra "ignorada" tenha explicação.
		if (request.hasPostData && postData === undefined && rulesNeedBody(rules, 'request')) {
			console.warn(
				`Corpo da request ${requestId} indisponível no CDP — regras com matcher de body não casam: ${url}`,
			);
		}
		// Phase 3: pipeline stage-aware substitui o `processRequestStage` legado.
		// `findMatchingRulesChain` retorna a chain ordenada de regras stage='request'
		// que casam; `processStageChain` achata em `PlannedAction[]` cortando no
		// primeiro terminal; `executeChain` itera o plan executando cada applier.
		const requestStageChain = findMatchingRulesChain(rules, 'request', {
			url,
			method,
			headers: requestHeaders,
			...(postData !== undefined ? { body: postData } : {}),
		});
		const { actions: plan } = processStageChain(requestStageChain);

		if (plan.length === 0) {
			// Pass-through: nenhuma regra stage='request' casou. Deixa a request
			// seguir normalmente — o Response stage poderá interceptá-la depois.
			await continueRequest(requestId);
			return;
		}

		const initialRequestSnapshot: RequestSnapshot = {
			url,
			method,
			headers: requestHeaders,
			...(postData !== undefined ? { postData } : {}),
		};
		const breakpoints: QueuedInterception[] = [];
		const pipelineCtx = createPipelineContext((entry) => breakpoints.push(entry));
		const startedAt = Date.now();
		let result: ChainResult;
		try {
			result = await executeChain(
				plan,
				requestId,
				'request',
				{ request: initialRequestSnapshot },
				pipelineCtx,
			);
		} catch (error) {
			const captureError = await abortFailedChain(requestId, error);
			timingTracker.discardByNetworkId(networkId);
			await recordCapture(requestId, {
				url,
				method,
				// 0 = a request não chegou à rede, mesma convenção das bloqueadas.
				status: 0,
				statusText: '',
				headers: {},
				type: resourceType,
				timestamp: startedAt,
				request: {
					headers: requestHeaders,
					...(postData !== undefined ? { postData } : {}),
				},
				response: { headers: {} },
				appliedTypes: toHistoryAppliedTypes(
					error instanceof ChainActionError ? error.appliedTypes : [],
				),
				captureError,
			});
			return;
		}

		// Persistência por tipo de terminal:
		// - mock/block: curto-circuitaram a rede; Response stage nunca verá esta
		//   request, então gravamos aqui.
		// - breakpoint: gravado como pendente (sem status) para aparecer na
		//   timeline; o Response stage substitui o registro com a resposta.
		// - sem terminal mas cdpReleased: requestModify/requestDelay continuaram a
		//   request — Response stage vai capturar e persistir normalmente.
		// - sem terminal sem cdpReleased (chain só com modifiers que não emitiram
		//   continue por algum motivo): não esperado, mas defensivo: continueRequest.
		// Phase 7: diff entre snapshot original × modificado por requestModify no
		// chain. Quando o chain só modifica (sem terminal) a request continua pra
		// rede e o map carrega o snapshot até o Response stage.
		const requestModified = diffRequestSnapshots(initialRequestSnapshot, result.requestSnapshot);
		const delayMs = totalDelayMs(plan);
		const effects: RequestStageEffects = {
			appliedTypes: toHistoryAppliedTypes(result.appliedTypes),
			...(requestModified ? { requestModified } : {}),
			...(delayMs !== undefined ? { delayMs } : {}),
		};

		if (result.terminated && result.terminalKind === 'mock' && result.responseSnapshot) {
			const persisted = buildRequestMockResponse(
				{
					url,
					method,
					resourceType,
					requestHeaders,
					postData,
				},
				result.responseSnapshot,
				startedAt,
				requestModified,
			);
			timingTracker.discardByNetworkId(networkId);
			await recordCapture(requestId, { ...persisted, ...effects });
		} else if (result.terminated && result.terminalKind === 'block') {
			const blockAction = plan.find((p) => p.action.type === 'block')?.action;
			const errorReason =
				blockAction && blockAction.type === 'block' ? blockAction.errorReason : 'Failed';
			const persisted = buildRequestBlockResponse(
				{ url, method, resourceType, requestHeaders, postData },
				errorReason,
				requestModified,
			);
			timingTracker.discardByNetworkId(networkId);
			await recordCapture(requestId, { ...persisted, ...effects });
		} else if (!result.terminated && !result.cdpReleased) {
			// Estado inválido do pipeline: chain casou (plan.length > 0) mas
			// executeChain retornou sem terminal nem release de CDP — não é o
			// fluxo normal. Em vez de fabricar pass-through silencioso (que
			// esconderia o bug — vide AGENTS.md / ADR-0004 "no fallbacks"), lançamos erro.
			// O outer catch em debuggerEventListener fail-requesta com
			// errorReason='Failed' (visível na UI) e loga o stack.
			throw new Error(
				`executeChain inválido para ${requestId}: terminated=false, cdpReleased=false. ` +
					`Plan length=${plan.length}, terminalKind=${result.terminalKind}. ` +
					'Suspeita: applier ignorou contrato de release.',
			);
		} else {
			// Segue (ou seguirá, após o breakpoint) para a rede: o Response stage
			// consome estes efeitos ao persistir.
			if (
				requestStageEffects.size >= MAX_REQUEST_STAGE_EFFECTS &&
				!requestStageEffects.has(requestId)
			) {
				const oldest = requestStageEffects.keys().next().value;
				if (oldest !== undefined) requestStageEffects.delete(oldest);
			}
			requestStageEffects.set(
				requestId,
				requestModified ? { ...effects, original: initialRequestSnapshot } : effects,
			);
			// Linka o fetchId já no Request stage para que Network.loadingFailed
			// localize e pode estes efeitos (e a pendência do breakpoint) se a
			// request morrer antes da resposta.
			timingTracker.linkFetchId(networkId, requestId);
			if (breakpoints.length === 0) return;

			// Só o histórico: o evento da sessão sai no desfecho da request, senão
			// ela apareceria duas vezes no replay.
			const persisted = persistRequest(requestId, {
				url,
				method,
				// 0 = ainda sem resposta HTTP, mesma convenção das bloqueadas.
				status: 0,
				statusText: '',
				headers: {},
				type: resourceType,
				timestamp: startedAt,
				request: {
					headers: requestHeaders,
					...(postData !== undefined ? { postData } : {}),
				},
				response: { headers: {} },
				isWaiting: true,
				...effects,
			});
			// `persistRequest` já avisou a UI de forma síncrona: publicar sem esperar o
			// IndexedDB evita uma janela em que a request morta voltaria para a fila.
			for (const entry of breakpoints) publishPendingInterception(entry);
			await persisted;
		}
		return;
	}

	// A partir daqui: Response stage — `isResponseStage` foi true, então
	// responseStatusCode é garantidamente um número.
	const responseHeaderArray = responseHeaders ?? [];
	const responseHeadersRecord = headersArrayToRecord(responseHeaderArray);
	const statusText = getHttpStatusPhrase(responseStatusCode, responseStatusText);
	const mimeType = getOptionalMimeTypeFromHeaders(responseHeadersRecord);
	const requestInfo: InterceptedResponse['request'] = {
		headers: requestHeaders,
		...(postData !== undefined ? { postData } : {}),
	};
	const responseInfo: InterceptedResponse['response'] = {
		headers: responseHeadersRecord,
	};

	console.log(`🟡 REQUEST PAUSED (Response stage): ${url}`);
	console.log('Request ID:', requestId);
	console.log('Method:', method);
	console.log('Resource Type:', resourceType);

	const withRequestEffects = consumeRequestStageEffects(requestId);

	// Nem toda resposta possui corpo disponível para captura (ex.: redirect/204/HEAD).
	const bodyUnavailableReason = getCaptureBodyUnavailableReason(method, responseStatusCode);
	const contentType = getHeaderValue(responseHeadersRecord, 'content-type');
	const captureBody = (): Promise<DecodedBody | { captureFailure: unknown }> =>
		getDecodedResponseBody(requestId, contentType).catch((error) => ({ captureFailure: error }));

	// Regras com matcher de body só podem ser avaliadas depois da captura.
	let captured =
		!bodyUnavailableReason && rulesNeedBody(rules, 'response') ? await captureBody() : undefined;

	const { actions: plan } = processStageChain(
		findMatchingRulesChain(rules, 'response', {
			url,
			method,
			headers: requestHeaders,
			responseHeaders: responseHeadersRecord,
			...(captured && 'body' in captured ? { body: captured.body } : {}),
		}),
	);
	const isMock = plan.at(-1)?.action.type === 'mock';

	// Mock substitui a resposta inteira: não precisa do corpo original.
	let body: string | undefined;
	let bodyEncoding: BodyEncoding | undefined;
	if (!bodyUnavailableReason && !isMock) {
		captured ??= await captureBody();
		if ('body' in captured) {
			({ body, bodyEncoding } = captured);
		} else {
			const error = captured.captureFailure;
			const captureError = getErrorMessage(error);
			console.error(`Falha ao capturar corpo da resposta para ${requestId}:`, error);

			// Network não pode esperar IndexedDB: continua a request antes de persistir.
			let continueErrorMessage: string | undefined;
			try {
				await continueRequest(requestId);
			} catch (continueError) {
				continueErrorMessage = getErrorMessage(continueError);
				console.error(
					`Falha ao continuar request ${requestId} após erro de captura:`,
					continueError,
				);
			}

			// linkFetchId após continueRequest: garante que o tracker sabe quem é o fetchId
			// caso o end (loadingFinished) ainda chegue mesmo sem corpo capturado.
			timingTracker.linkFetchId(networkId, requestId);

			const failedCaptureRequest: InterceptedResponse = {
				url,
				method,
				status: responseStatusCode,
				statusText,
				headers: responseHeadersRecord,
				...(mimeType !== undefined ? { mimeType } : {}),
				type: resourceType,
				timestamp: Date.now(),
				request: requestInfo,
				response: responseInfo,
				captureError: continueErrorMessage
					? `${captureError}; falha ao continuar request: ${continueErrorMessage}`
					: captureError,
				// A resposta seguiu intacta: nenhuma regra de resposta rodou.
				...withRequestEffects([]),
			};

			recordCapture(requestId, failedCaptureRequest).catch((persistError) => {
				console.error(`Falha ao persistir erro de captura para ${requestId}:`, persistError);
			});
			return;
		}
	}

	// `response.*` guarda sempre o que o servidor devolveu; o que as regras
	// alteraram vai em `responseModified`.
	const baseRecord = buildResponseSnapshot({
		url,
		method,
		status: responseStatusCode,
		statusText,
		responseHeaders: responseHeadersRecord,
		mimeType,
		resourceType,
		requestHeaders,
		postData,
		body,
		bodyEncoding,
		bodyUnavailableReason: isMock ? undefined : bodyUnavailableReason,
		timestamp: Date.now(),
	});

	if (isMock) {
		// Mock não viaja na rede: descarta o timing pendente.
		timingTracker.discardByNetworkId(networkId);
	} else {
		// Quando Network.loadingFinished chegar (tipicamente depois do paused),
		// o tracker emitirá `requestUpdated` com a duration final.
		timingTracker.linkFetchId(networkId, requestId);
	}

	if (plan.length > 0) {
		await runResponseChain(plan, {
			requestId,
			request: {
				url,
				method,
				headers: requestHeaders,
				...(postData !== undefined && { postData }),
			},
			response: {
				status: responseStatusCode,
				statusPhrase: statusText,
				headers: responseHeadersRecord,
				headerEntries: responseHeaderArray,
				...(body !== undefined ? { body, bodyEncoding } : {}),
			},
			baseRecord,
			withRequestEffects,
		});
		return;
	}

	// Pass-through: a rede tem prioridade sobre IndexedDB. Continua a request primeiro
	// e só depois dispara persistência (fire-and-forget) — assim páginas com muitas
	// requests/IndexedDB lento não acumulam latência artificial no tráfego não-interceptado.
	let continueErrorMessage: string | undefined;
	try {
		await continueRequest(requestId);
	} catch (error) {
		continueErrorMessage = getErrorMessage(error);
		console.error(`Falha ao continuar request ${requestId}:`, error);
	}

	const record: InterceptedResponse = {
		...baseRecord,
		...withRequestEffects([]),
		...(continueErrorMessage ? { captureError: continueErrorMessage } : {}),
	};
	recordCapture(requestId, record).catch((persistError) => {
		console.error(`Falha ao persistir request ${requestId}:`, persistError);
	});
	ingestInsightsFor(record);

	// Recommendations engine — só roda no pass-through (resposta real do
	// servidor). Respostas alteradas por regra são puladas pra evitar recomendar
	// sobre payload sintético. Hits são broadcast como liveRecommendation e
	// persistidos quando há sessão ativa.
	if (attachedTabId !== null) {
		await runRecommendationsForResponse(attachedTabId, networkId, requestId, record);
	}
}

// Retira os efeitos do Request stage (a entry nunca sobrevive ao desfecho da
// request) e devolve como combiná-los com o que rodou no Response stage.
function consumeRequestStageEffects(
	requestId: string,
): (executed: AppliedType[]) => Partial<InterceptedResponse> {
	const effects = requestStageEffects.get(requestId);
	requestStageEffects.delete(requestId);
	return (executed) => {
		const responseTypes = toHistoryAppliedTypes(executed);
		if (!effects) return { appliedTypes: responseTypes };
		const appliedTypes = executed.length > 0 ? responseTypes : [];
		const { original, ...history } = effects;
		return {
			...history,
			...(original && {
				url: original.url,
				method: original.method,
				request: {
					headers: original.headers,
					...(original.postData !== undefined && { postData: original.postData }),
				},
			}),
			appliedTypes: [...new Set([...effects.appliedTypes, ...appliedTypes])],
		};
	};
}

// A rede falhou (DNS, conexão recusada, CORS, bloqueio de outra extensão). Não
// há resposta para as regras agirem: registra o motivo e deixa o Chrome
// entregar o erro à página.
async function handleNetworkFailure(
	requestId: string,
	networkId: string | undefined,
	resourceType: string,
	request: RequestSnapshot,
	errorReason: string,
): Promise<void> {
	const withRequestEffects = consumeRequestStageEffects(requestId);
	timingTracker.linkFetchId(networkId, requestId);
	let captureError = `Falha de rede (${errorReason}).`;
	try {
		await continueRequest(requestId);
	} catch (error) {
		console.error(`Falha ao liberar ${requestId} após erro de rede:`, error);
		captureError += ` Falha ao continuar request: ${getErrorMessage(error)}`;
	}
	await recordCapture(requestId, {
		url: request.url,
		method: request.method,
		// 0 = nenhuma resposta HTTP, mesma convenção das requests bloqueadas.
		status: 0,
		statusText: errorReason,
		headers: {},
		type: resourceType,
		timestamp: Date.now(),
		request: {
			headers: request.headers,
			...(request.postData !== undefined ? { postData: request.postData } : {}),
		},
		response: { headers: {} },
		captureError,
		...withRequestEffects([]),
	});
}

// Saída única do histórico: persiste (já com a redação aplicada) e emite o
// evento de rede na sessão de replay. `persistRequest` redige o objeto antes do
// primeiro await, então o evento nunca vê o conteúdo original.
async function recordCapture(requestId: string, record: InterceptedResponse): Promise<void> {
	const persisted = persistRequest(requestId, record);
	if (attachedTabId !== null) {
		emitNetworkEventForSession(attachedTabId, requestId, record).catch((err) => {
			console.warn(`[session] emitNetworkEventForSession falhou para ${requestId}:`, err);
		});
	}
	await persisted;
}

// Sub-projeto 3 — pipeline: extrai signals da response e atualiza techs do host.
// O tráfego vem da aba anexada — é nela que os sinais são contabilizados.
function ingestInsightsFor(record: InterceptedResponse): void {
	if (attachedTabId === null) return;
	try {
		ingestBgSignalsForRequest(attachedTabId, record);
	} catch (err) {
		console.warn('[live-insights] falha em ingestBgSignalsForRequest:', err);
	}
}

interface ResponseChainInput {
	requestId: string;
	request: RequestSnapshot;
	response: ResponseSnapshot;
	baseRecord: InterceptedResponse;
	withRequestEffects: (executed: AppliedType[]) => Partial<InterceptedResponse>;
}

// Executa a chain de regras do Response stage e registra o desfecho. Em falha,
// a request é abortada e o erro fica visível no histórico — devolver a resposta
// original esconderia que a regra não funcionou.
async function runResponseChain(plan: PlannedAction[], input: ResponseChainInput): Promise<void> {
	const { requestId, request, response, baseRecord, withRequestEffects } = input;
	const startedAt = Date.now();
	const breakpoints: QueuedInterception[] = [];
	let result: ChainResult;
	try {
		result = await executeChain(
			plan,
			requestId,
			'response',
			{ request, response },
			createPipelineContext((entry) => breakpoints.push(entry)),
		);
	} catch (error) {
		const captureError = await abortFailedChain(requestId, error);
		await recordCapture(requestId, {
			...baseRecord,
			...withRequestEffects(error instanceof ChainActionError ? error.appliedTypes : []),
			captureError,
		});
		return;
	}

	const effects = withRequestEffects(result.appliedTypes);
	if (result.terminalKind === 'mock' && result.responseSnapshot) {
		await recordCapture(requestId, {
			...buildRequestMockResponse(
				{
					url: request.url,
					method: request.method,
					resourceType: baseRecord.type,
					requestHeaders: request.headers,
					postData: request.postData,
				},
				result.responseSnapshot,
				startedAt,
			),
			...effects,
		});
		return;
	}

	const responseModified = result.responseSnapshot
		? diffResponseSnapshots(response, result.responseSnapshot)
		: undefined;
	const delayMs = totalDelayMs(plan);
	const record: InterceptedResponse = {
		...baseRecord,
		...effects,
		...(responseModified ? { responseModified } : {}),
		...(result.appliedTypes.includes('transform') ? { isTransformed: true } : {}),
		...(delayMs !== undefined ? { delayMs } : {}),
		...(result.terminalKind === 'breakpoint' ? { isWaiting: true } : {}),
	};
	await recordCapture(requestId, record);
	ingestInsightsFor(record);

	for (const entry of breakpoints) {
		pendingResponses[requestId] = record;
		publishPendingInterception(entry);
		chrome.runtime
			.sendMessage({
				action: 'newPendingResponse',
				requestId,
				url: record.url,
				method: record.method,
				status: record.status,
				statusText: record.statusText,
				type: record.type,
				mimeType: record.mimeType,
				response: record,
			})
			.catch(() => {
				// UI fechada: sem listener para o broadcast.
			});
	}
}

// Helper function to continue a request
async function continueRequest(requestId: string): Promise<void> {
	await sendDebuggerCommand('Fetch.continueRequest', { requestId });
	console.log(`Continued request ${requestId}`);
}

// Garante que o offscreen document está vivo. O service worker MV3 não tem
// `document` nem pode usar `new Function` (CSP), por isso o transform
// avançado (JS) é executado num iframe sandbox hospedado dentro de um
// offscreen document. Esta função é idempotente — se o documento já existe,
// não cria de novo.
const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
let offscreenReady: Promise<void> | null = null;

// Uma única verificação/criação em voo, compartilhada por todas as chamadas:
// `hasDocument()` já responde true enquanto a página ainda carrega, e a mensagem
// enviada antes de o listener dela existir se perderia.
function ensureOffscreenDocument(): Promise<void> {
	offscreenReady ??= createOffscreenDocumentIfMissing().finally(() => {
		offscreenReady = null;
	});
	return offscreenReady;
}

async function createOffscreenDocumentIfMissing(): Promise<void> {
	const offscreenApi = (
		chrome as unknown as {
			offscreen?: {
				hasDocument?: () => Promise<boolean>;
				createDocument: (options: {
					url: string;
					reasons: string[];
					justification: string;
				}) => Promise<void>;
				closeDocument?: () => Promise<void>;
			};
		}
	).offscreen;
	if (!offscreenApi || typeof offscreenApi.createDocument !== 'function') {
		throw new Error(
			'chrome.offscreen API indisponível — Transform avançado requer Chrome 109+ com permissão "offscreen".',
		);
	}
	if (offscreenApi.hasDocument && (await offscreenApi.hasDocument())) {
		return;
	}
	await offscreenApi.createDocument({
		url: OFFSCREEN_DOCUMENT_PATH,
		reasons: ['DOM_PARSER'],
		justification:
			'Executar JavaScript do usuário em sandbox isolado para regras de Transform avançadas (US-017).',
	});
}

async function runAdvancedTransformInOffscreen(
	script: string,
	parsedResponse: unknown,
	timeoutMs = 5000,
): Promise<AdvancedTransformResult> {
	await ensureOffscreenDocument();
	const id = `adv-${Date.now()}-${Math.random().toString(36).slice(2)}`;
	const reply = (await chrome.runtime.sendMessage({
		target: 'offscreen',
		action: 'runAdvancedTransform',
		id,
		script,
		response: parsedResponse,
		timeoutMs,
	})) as AdvancedTransformResult | undefined;
	if (!reply || typeof reply !== 'object') {
		return { ok: false, error: 'Offscreen não retornou resposta para runAdvancedTransform' };
	}
	return reply;
}

// Handle debugger detached event
chrome.debugger.onDetach.addListener((debuggeeId: chrome.debugger.Debuggee, reason: string) => {
	const tabId = attachedTabId;
	if (tabId === null || debuggeeId.tabId !== tabId) return;
	console.log(`Debugger detached: ${reason}`);
	isDebugging = false;
	attachedTabId = null;
	// Detach externo (usuário fechou a aba, cancelou a infobar, crash) não
	// passa pelo stopDebugging: precisamos encerrar a gravação e limpar o
	// estado local aqui para não deixar sessão zumbi/Maps órfãos.
	const cleanup = (async () => {
		for (const requestId of new Set([
			...Object.keys(pendingResponses),
			...pendingInterceptions.keys(),
		])) {
			await patchRequest(requestId, pendingUpdatesOnStop(requestId));
		}
		try {
			await stopRecordingForTab(tabId);
		} catch (err) {
			console.warn('[session] auto-stop de gravação após detach falhou:', err);
		}
		cleanupLocalSessionState();
	})();
	externalDetachCleanup = cleanup;
	void cleanup.finally(() => {
		if (externalDetachCleanup === cleanup) externalDetachCleanup = null;
	});
});

// --- helpers de teste (não usar em produção) ---
export const _testStartDebugging = startDebugging;
export const _testStopDebugging = stopDebugging;
export const _testPersistRequest = persistRequest;
export const _testPatchRequest = patchRequest;
export const _testPendingRequestModifiedSize = () => requestStageEffects.size;
