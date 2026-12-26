// Runner que executa scripts JS avançados de Transform sobre uma resposta
// JSON de exemplo, retornando a saída transformada ou o erro.
//
// Em produção (extension page MV3), o CSP padrão proíbe `new Function`.
// Para contornar, declaramos uma `sandbox.html` em `manifest.json` —
// páginas sandbox rodam em origem nula com CSP relaxado e podem avaliar
// código dinâmico. Comunicação acontece via iframe + postMessage.
//
// Em testes (jsdom) e ambientes onde `chrome.runtime.getURL` não está
// disponível, caímos em execução direta com `new Function`. Filosofia
// "no fallbacks" do projeto se mantém: erros de execução sempre voltam
// ao chamador como `{ ok: false, error }`, nunca silenciados.

import { i18n } from '@/i18n/instance';
import { SandboxHost } from './sandboxHost';

export type AdvancedScriptResult = { ok: true; output: unknown } | { ok: false; error: string };

let sandboxHost: SandboxHost | null = null;
let detectedDirectEval: boolean | null = null;

function canUseDirectEval(): boolean {
	if (detectedDirectEval !== null) return detectedDirectEval;
	try {
		const fn = new Function('return 1');
		fn();
		detectedDirectEval = true;
	} catch {
		detectedDirectEval = false;
	}
	return detectedDirectEval;
}

function getSandboxUrl(): string | null {
	const c = (globalThis as { chrome?: { runtime?: { getURL?: (path: string) => string } } }).chrome;
	if (c?.runtime?.getURL) {
		try {
			return c.runtime.getURL('sandbox.html');
		} catch {
			return null;
		}
	}
	return null;
}

function getSandboxHost(): SandboxHost | null {
	if (sandboxHost) return sandboxHost;
	if (typeof document === 'undefined') return null;
	const url = getSandboxUrl();
	if (!url) return null;
	sandboxHost = new SandboxHost(url);
	return sandboxHost;
}

function runDirect(script: string, response: unknown): Promise<AdvancedScriptResult> {
	return new Promise((resolve) => {
		let fn: (response: unknown) => unknown;
		try {
			fn = new Function('response', script) as (response: unknown) => unknown;
		} catch (err) {
			resolve({
				ok: false,
				error: i18n.t('ruleEditor:scriptRunner.syntaxError', { message: (err as Error).message }),
			});
			return;
		}
		try {
			const output = fn(response);
			resolve({ ok: true, output });
		} catch (err) {
			resolve({
				ok: false,
				error: i18n.t('ruleEditor:scriptRunner.runtimeError', { message: (err as Error).message }),
			});
		}
	});
}

async function runInSandbox(
	host: SandboxHost,
	script: string,
	response: unknown,
	timeoutMs: number,
	signal: AbortSignal | undefined,
): Promise<AdvancedScriptResult> {
	const result = await host.run(script, response, { timeoutMs, signal });
	if (result.ok) return result;
	switch (result.reason) {
		case 'script':
			return { ok: false, error: result.error };
		case 'timeout':
			return { ok: false, error: i18n.t('ruleEditor:scriptRunner.timeout', { ms: timeoutMs }) };
		case 'notReady':
			return { ok: false, error: i18n.t('ruleEditor:scriptRunner.sandboxNotReady') };
		case 'aborted':
			return { ok: false, error: i18n.t('ruleEditor:scriptRunner.aborted') };
	}
}

export interface RunAdvancedScriptOptions {
	timeoutMs?: number;
	/** Cancela a execução quando o resultado deixa de interessar (script editado). */
	signal?: AbortSignal;
	/**
	 * Força o uso de execução direta (apenas para testes — em produção o
	 * CSP da extension page bloqueia `new Function`).
	 */
	forceDirect?: boolean;
}

export async function runAdvancedScript(
	script: string,
	response: unknown,
	options: RunAdvancedScriptOptions = {},
): Promise<AdvancedScriptResult> {
	const timeoutMs = options.timeoutMs ?? 5000;

	if (script.trim().length === 0) {
		return { ok: false, error: i18n.t('ruleEditor:scriptRunner.emptyScript') };
	}

	if (options.forceDirect || (canUseDirectEval() && !getSandboxUrl())) {
		return runDirect(script, response);
	}

	const host = getSandboxHost();
	if (host) return runInSandbox(host, script, response, timeoutMs, options.signal);

	if (canUseDirectEval()) return runDirect(script, response);

	return {
		ok: false,
		error: i18n.t('ruleEditor:scriptRunner.unavailable'),
	};
}

/**
 * Util para testes — limpa estado de módulo entre suites.
 */
export function __resetAdvancedScriptRunnerForTests(): void {
	sandboxHost?.dispose();
	sandboxHost = null;
	detectedDirectEval = null;
}
