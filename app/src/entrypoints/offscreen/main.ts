import { SandboxHost, type SandboxFailure } from '@/lib/sandboxHost';

// Bridge entre o service worker (background.ts) e o sandbox de execução de
// JavaScript (`sandbox.html`).
//
// Por que existe: o service worker do MV3 não tem `document` nem `window`,
// então não consegue criar um iframe nem usar `new Function` (CSP). A página
// `sandbox.html` é declarada como `sandbox.pages` no manifest — Chrome a
// serve em origem nula com CSP relaxado, permitindo `new Function`. Mas só
// pode ser instanciada via iframe a partir de uma página da extensão.
//
// Esta página `offscreen.html` é criada via `chrome.offscreen.createDocument`
// pelo background, hospeda o iframe do sandbox e expõe um canal de mensagens
// (`chrome.runtime.sendMessage`) que o service worker pode usar.
//
// Protocolo: `{ target: 'offscreen', action: 'runAdvancedTransform', script,
// response, timeoutMs? }` → resposta `AdvancedScriptResult`.
// O background envia com `target: 'offscreen'` para que seu próprio listener
// possa ignorar a mensagem (early-return) e não competir pelo `sendResponse`.

interface RunAdvancedTransformMessage {
	target: 'offscreen';
	action: 'runAdvancedTransform';
	id: string;
	script: string;
	response: unknown;
	timeoutMs?: number;
}

interface OffscreenReply {
	ok: boolean;
	output?: unknown;
	error?: string;
}

const DEFAULT_TIMEOUT_MS = 5000;
const sandbox = new SandboxHost(chrome.runtime.getURL('sandbox.html'));

// Garante desmontagem explícita do iframe sandbox quando o service worker
// encerra o offscreen document via `chrome.offscreen.closeDocument()`.
window.addEventListener('pagehide', () => {
	sandbox.dispose();
});

function describeFailure(failure: SandboxFailure, timeoutMs: number): string {
	switch (failure.reason) {
		case 'script':
			return failure.error;
		case 'timeout':
			return `Timeout: sandbox não respondeu em ${timeoutMs}ms`;
		case 'notReady':
			return 'Sandbox não inicializado: contentWindow ausente';
		case 'aborted':
			return 'Execução do script cancelada';
	}
}

function isRunAdvancedTransformMessage(value: unknown): value is RunAdvancedTransformMessage {
	if (typeof value !== 'object' || value === null) return false;
	const v = value as Record<string, unknown>;
	return (
		v.target === 'offscreen' &&
		v.action === 'runAdvancedTransform' &&
		typeof v.id === 'string' &&
		typeof v.script === 'string' &&
		'response' in v
	);
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
	if (!isRunAdvancedTransformMessage(message)) return false;

	const timeoutMs = message.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	void sandbox.run(message.script, message.response, { timeoutMs }).then((result) => {
		sendResponse(
			(result.ok
				? result
				: { ok: false, error: describeFailure(result, timeoutMs) }) satisfies OffscreenReply,
		);
	});

	return true; // resposta assíncrona
});
