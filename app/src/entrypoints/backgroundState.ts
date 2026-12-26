import type { QueuedInterception, RequestSnapshot } from '@/lib/interceptionPipeline';
import { redactBody } from '@/lib/session/privacy/bodyRedactor';
import { getPrivacyConfig } from '@/lib/session/privacy/config';
import { redactHeaders } from '@/lib/session/privacy/headerRedactor';
import type { RedactionConfig } from '@/lib/session/types';
import type { AppliedType, InterceptedResponse, RequestModificationSnapshot, Rule } from '@/types';
import { EMPTY_SESSION_MARKER, type SessionMarker } from '@/types/sessionMarker';

// O que a chain do Request stage fez com uma request que seguiu para a rede.
// O Response stage da mesma `requestId` consome a entry ao persistir. Terminais
// (mock/block) gravam direto no registro e NÃO entram neste map.
export interface RequestStageEffects {
	appliedTypes: AppliedType[];
	requestModified?: RequestModificationSnapshot;
	delayMs?: number;
	editedAtRuntime?: true;
}

// Cap defensivo: se uma request alterada no Request stage nunca chegar ao
// Response stage (redirect, abort, falha), a entry é podada por
// Network.loadingFailed; ainda assim limitamos o tamanho para evitar
// crescimento sem limite em sessões longas.
export const MAX_REQUEST_STAGE_EFFECTS = 2000;

// Phase 3 (dual-stage): fila unificada de interceptações pendentes. Cobre
// ambos os stages (Request e Response) — populada pelos appliers
// applyRequestBreakpoint/applyResponseBreakpoint via createPipelineContext.
export const pendingInterceptions: Map<string, QueuedInterception> = new Map();
// O CDP pode ecoar no Response stage a request já editada. Guardamos o
// original só para os diffs e apenas até o desfecho, separado do registro público.
export const requestStageEffects = new Map<
	string,
	RequestStageEffects & { original?: RequestSnapshot }
>();

// Coalesce timing updates (duration + networkTiming chegam quase juntos via
// callbacks separados). Um único patchRequest ao final reduz pela metade os
// IDB writes do requests store + os espelhamentos em session.
export const pendingTimingPatches = new Map<string, Partial<InterceptedResponse>>();
export const pendingTimingTimers = new Map<string, ReturnType<typeof setTimeout>>();

// Estado mutável compartilhado entre `background.ts`, `requestPersistence.ts`
// e `debugLifecycle.ts`. Mantido num único objeto para evitar exports `_test*`
// no entrypoint de produção e permitir import direto nos módulos irmãos/testes.
export const bgState = {
	isDebugging: false,
	attachedTabId: null as number | null,
	rules: [] as Rule[],
	pendingResponses: {} as Record<string, InterceptedResponse>,
	allRequests: {} as Record<string, InterceptedResponse>,
	interceptorTabId: null as number | null,
	// SessionMarker: dois pontos de tempo que delimitam as janelas "Sessão" e
	// "Página atual" exibidas pelo NetworkMetricsBar do header. Persistido em
	// chrome.storage.local pra sobreviver ao reload do service worker (MV3).
	sessionMarker: { ...EMPTY_SESSION_MARKER } as SessionMarker,
	// privacyConfig em cache local. Carregado de chrome.storage.local no boot e
	// recarregado em chrome.storage.onChanged. Quando null (boot ainda não
	// terminou), os capture sites pulam a redação — best-effort, não falha.
	livePrivacyConfig: null as RedactionConfig | null,
	externalDetachCleanup: null as Promise<void> | null,
};

export function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function isDebuggerDetachedError(error: unknown): boolean {
	const message = getErrorMessage(error).toLowerCase();
	return (
		message.includes('debugger is not attached') ||
		message.includes('not attached to the tab') ||
		message.includes('no tab with id') ||
		message.includes('the tab was closed')
	);
}

export async function reloadPrivacyConfig(): Promise<void> {
	try {
		bgState.livePrivacyConfig = await getPrivacyConfig();
	} catch (err) {
		console.warn('[privacy] reloadPrivacyConfig falhou:', err);
	}
}

// Aplica redação em headers (resposta + requisição) e body de um InterceptedResponse.
// Muta in-place para minimizar custo — a InterceptedResponse já é construída neste
// frame (não há leitor concorrente). Chamado antes de persistRequest e
// emitNetworkEventForSession nos pontos de captura.
export function applyPrivacyToInterceptedResponse(resp: InterceptedResponse): void {
	const cfg = bgState.livePrivacyConfig;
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

export function broadcastToUI(action: string, payload: Record<string, unknown>): void {
	// Side panel (sidepanel.html) e popup não são "tabs" — chrome.tabs.sendMessage
	// só alcança a página de opções carregada como aba normal. Para cobrir todas
	// as extension pages abertas, complementamos com chrome.runtime.sendMessage,
	// que entrega para todas as views da extensão (options + sidepanel + popup).
	if (bgState.interceptorTabId !== null) {
		chrome.tabs.sendMessage(bgState.interceptorTabId, { action, ...payload }).catch(() => {
			// UI fechada ou navegando — sem problema; o IndexedDB permanece como fonte de verdade.
		});
	}
	chrome.runtime.sendMessage({ action, ...payload }).catch(() => {
		// Sem listener ativo (todas as UIs fechadas) — sem problema.
	});
}

// `broadcastToUI` já entrega para options + sidepanel; este helper só
// centraliza o nome da action para os call sites de gravação.
export function broadcastRecordingState(payload: {
	tabId: number;
	active: boolean;
	sessionId?: string;
}): void {
	broadcastToUI('recordingStateChanged', payload);
}

export function broadcastSessionMarker(): void {
	broadcastToUI('sessionMarkerUpdated', { sessionMarker: bgState.sessionMarker });
}

export async function persistSessionMarker(): Promise<void> {
	try {
		await chrome.storage.local.set({ sessionMarker: bgState.sessionMarker });
	} catch (err) {
		console.error('Erro ao persistir sessionMarker:', err);
	}
}

export async function loadSessionMarker(): Promise<void> {
	try {
		const result = (await chrome.storage.local.get(['sessionMarker'])) as {
			sessionMarker?: SessionMarker;
		};
		if (result.sessionMarker) {
			bgState.sessionMarker = result.sessionMarker;
		}
	} catch (err) {
		console.error('Erro ao carregar sessionMarker:', err);
	}
}
