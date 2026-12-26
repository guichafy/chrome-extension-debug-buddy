import type { AdvancedTransformResult } from '@/lib/interceptionPipeline';
import type { Rule } from '@/types';

// Gerencia o ciclo de vida do offscreen document (`offscreen.html`) usado para
// hospedar o iframe `sandbox.html` que executa scripts avançados de Transform.
// O service worker MV3 não tem DOM nem pode usar `new Function` (CSP).
//
// Usamos `IFRAME_SCRIPTING` porque o offscreen document cria e se comunica com
// o iframe sandbox via `postMessage` (e não usa `DOMParser`). O documento é
// criado sob demanda e encerrado via `chrome.offscreen.closeDocument()` ao
// parar a depuração, após inatividade ou quando não há mais regras avançadas
// ativas.

export const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
export const OFFSCREEN_REASON = 'IFRAME_SCRIPTING';
export const OFFSCREEN_JUSTIFICATION =
	'Host the sandboxed sandbox.html iframe to evaluate user-defined JavaScript transform rules in isolation (MV3 service workers cannot host iframes or run dynamic code).';
export const OFFSCREEN_IDLE_TIMEOUT_MS = 30_000;

interface OffscreenApi {
	hasDocument?: () => Promise<boolean>;
	createDocument: (options: {
		url: string;
		reasons: string[];
		justification: string;
	}) => Promise<void>;
	closeDocument?: () => Promise<void>;
}

let offscreenReady: Promise<void> | null = null;
let offscreenClosing: Promise<boolean> | null = null;
let inFlightTransforms = 0;
let idleCloseTimer: ReturnType<typeof setTimeout> | null = null;

function getOffscreenApi(): OffscreenApi | undefined {
	return (chrome as unknown as { offscreen?: OffscreenApi }).offscreen;
}

function clearIdleCloseTimer(): void {
	if (idleCloseTimer !== null) {
		clearTimeout(idleCloseTimer);
		idleCloseTimer = null;
	}
}

function scheduleIdleClose(): void {
	clearIdleCloseTimer();
	idleCloseTimer = setTimeout(() => {
		idleCloseTimer = null;
		if (inFlightTransforms > 0) return;
		void closeOffscreenDocument().catch((err) => {
			console.warn('[offscreen] falha ao fechar documento por inatividade:', err);
		});
	}, OFFSCREEN_IDLE_TIMEOUT_MS);
}

async function hasOffscreenDocument(offscreenApi: OffscreenApi): Promise<boolean> {
	const getContexts = (
		chrome.runtime as unknown as {
			getContexts?: (filter: {
				contextTypes: string[];
				documentUrls: string[];
			}) => Promise<unknown[]>;
		}
	)?.getContexts;
	if (typeof getContexts === 'function') {
		const contexts = await getContexts({
			contextTypes: ['OFFSCREEN_DOCUMENT'],
			documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)],
		});
		return contexts.length > 0;
	}
	if (typeof offscreenApi.hasDocument === 'function') {
		return offscreenApi.hasDocument();
	}
	throw new Error(
		'Nem chrome.runtime.getContexts nem chrome.offscreen.hasDocument estão disponíveis para verificar o offscreen document.',
	);
}

// Uma única verificação/criação em voo, compartilhada por todas as chamadas:
// `hasDocument()`/`getContexts()` pode responder true enquanto a página ainda
// carrega, e mensagens enviadas antes do listener existir se perderiam.
export function ensureOffscreenDocument(): Promise<void> {
	clearIdleCloseTimer();
	offscreenReady ??= createOffscreenDocumentIfMissing().finally(() => {
		offscreenReady = null;
	});
	return offscreenReady;
}

async function createOffscreenDocumentIfMissing(): Promise<void> {
	if (offscreenClosing) {
		try {
			await offscreenClosing;
		} catch {
			// Erro do close anterior já foi entregue ao chamador dele; seguimos para
			// verificar o estado real antes de criar.
		}
	}
	const offscreenApi = getOffscreenApi();
	if (!offscreenApi || typeof offscreenApi.createDocument !== 'function') {
		throw new Error(
			'chrome.offscreen API indisponível — Transform avançado requer Chrome 109+ com permissão "offscreen".',
		);
	}
	if (await hasOffscreenDocument(offscreenApi)) {
		return;
	}
	await offscreenApi.createDocument({
		url: OFFSCREEN_DOCUMENT_PATH,
		reasons: [OFFSCREEN_REASON],
		justification: OFFSCREEN_JUSTIFICATION,
	});
}

/**
 * Encerra o offscreen document ativo via `chrome.offscreen.closeDocument()`.
 * Retorna `true` se o documento existia e foi fechado, ou `false` se não havia
 * documento aberto (ou se há transforms em voo sem `force: true`).
 */
export function closeOffscreenDocument(options?: { force?: boolean }): Promise<boolean> {
	const force = options?.force === true;
	clearIdleCloseTimer();
	if (!force && inFlightTransforms > 0) {
		return Promise.resolve(false);
	}
	offscreenClosing ??= performCloseOffscreenDocument(force).finally(() => {
		offscreenClosing = null;
	});
	return offscreenClosing;
}

async function performCloseOffscreenDocument(force: boolean): Promise<boolean> {
	if (offscreenReady) {
		try {
			await offscreenReady;
		} catch {
			// Mesmo se a criação falhou, verificamos o estado atual antes de encerrar.
		}
	}
	if (!force && inFlightTransforms > 0) {
		return false;
	}
	const offscreenApi = getOffscreenApi();
	if (!offscreenApi || typeof offscreenApi.closeDocument !== 'function') {
		return false;
	}
	if (!(await hasOffscreenDocument(offscreenApi))) {
		return false;
	}
	await offscreenApi.closeDocument();
	return true;
}

export function hasEnabledAdvancedTransformRule(rules: Rule[]): boolean {
	return rules.some(
		(rule) =>
			rule.enabled &&
			rule.actions.some(
				(action) => action.enabled && action.type === 'transform' && action.mode === 'advanced',
			),
	);
}

export async function runAdvancedTransformInOffscreen(
	script: string,
	parsedResponse: unknown,
	timeoutMs = 5000,
): Promise<AdvancedTransformResult> {
	inFlightTransforms += 1;
	clearIdleCloseTimer();
	try {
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
	} finally {
		inFlightTransforms = Math.max(0, inFlightTransforms - 1);
		if (inFlightTransforms === 0) {
			scheduleIdleClose();
		}
	}
}
