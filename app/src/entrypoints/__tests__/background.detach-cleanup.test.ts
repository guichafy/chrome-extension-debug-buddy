import { recorder } from '@/lib/session/recorder';
import { _resetForTests, sessionStore } from '@/lib/session/storage';
import { installBackgroundChromeStubs } from '@/test/backgroundChromeStubs';
import { createDebuggerSendCommandMock } from '@/test/chromeEventMock';
import type { Rule } from '@/types/rules';
import { beforeEach, describe, expect, test, vi } from 'vitest';

let stubs: ReturnType<typeof installBackgroundChromeStubs>;

function makeRule(overrides: Partial<Rule>): Rule {
	const now = Date.now();
	return {
		id: 'rule-lifecycle',
		name: 'rule',
		enabled: true,
		stage: 'request',
		matchers: [],
		actions: [],
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
}

function breakpointRule(urlPattern: string): Rule {
	return makeRule({
		id: 'rule-breakpoint',
		stage: 'request',
		matchers: [{ type: 'url', enabled: true, pattern: urlPattern, isRegex: false }],
		actions: [{ type: 'breakpoint', enabled: true, description: 'pausa' }],
	});
}

function requestModifyRule(urlPattern: string): Rule {
	return makeRule({
		id: 'rule-modify',
		stage: 'request',
		matchers: [{ type: 'url', enabled: true, pattern: urlPattern, isRegex: false }],
		actions: [{ type: 'requestModify', enabled: true, addHeaders: { 'X-Injected': '1' } }],
	});
}

function pausedParams(overrides: Record<string, unknown> = {}) {
	return {
		requestId: 'fetch-1',
		request: { url: 'https://example.com/api/echo', method: 'GET', headers: {} },
		resourceType: 'Fetch',
		networkId: 'net-1',
		...overrides,
	};
}

function seedRules(rules: Rule[]): void {
	(chrome.storage.local as unknown as { _data: Record<string, unknown> })._data = { rules };
}

function sendToBackground(message: Record<string, unknown>): unknown {
	let response: unknown;
	stubs.runtimeOnMessage.emit(message, {}, (value?: unknown) => {
		response = value;
	});
	return response;
}

function getPendingInterceptions(): Record<string, unknown> {
	const response = sendToBackground({ action: 'getPendingInterceptions' }) as
		| { pendingInterceptions?: Record<string, unknown> }
		| undefined;
	return response?.pendingInterceptions ?? {};
}

function getDebuggingStatus(): boolean {
	const response = sendToBackground({ action: 'getDebuggingStatus' }) as
		| { isDebugging?: boolean }
		| undefined;
	return response?.isDebugging === true;
}

function getPendingResponses(): Record<string, unknown> {
	const response = sendToBackground({ action: 'getPendingResponses' }) as
		| { pendingResponses?: Record<string, unknown> }
		| undefined;
	return response?.pendingResponses ?? {};
}

function getAllRequests(): Record<string, unknown> {
	const response = sendToBackground({ action: 'getAllRequests' }) as
		| { allRequests?: Record<string, unknown> }
		| undefined;
	return response?.allRequests ?? {};
}

function disableRecording(): void {
	(chrome.storage.local as unknown as { _data: Record<string, unknown> })._data.recordingDisabled =
		true;
}

function callsFor(method: string): unknown[][] {
	return stubs.sendCommand.mock.calls.filter((call) => call[1] === method);
}

async function waitUntil(predicate: () => boolean | Promise<boolean>, timeoutMs = 3000) {
	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		if (await predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error('Timeout aguardando condição');
}

beforeEach(async () => {
	recorder._resetLimitsForTests();
	_resetForTests();
	await sessionStore.clear();
	(chrome.storage.local as unknown as { _data: Record<string, unknown> })._data = {};
	stubs = installBackgroundChromeStubs();
	(chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>).mockImplementation(
		async () => ({}),
	);
	vi.resetModules();
});

async function loadDebugLifecycle() {
	await import('../background');
	const lifecycle = await import('../debugLifecycle');
	const state = await import('../backgroundState');
	return { ...lifecycle, requestStageEffects: state.requestStageEffects };
}

describe('ciclo de vida da interceptação — cleanup e detach externo', () => {
	test('stopDebugging libera pendingInterceptions, encerra gravação e remove listener', async () => {
		seedRules([breakpointRule('/api/echo')]);
		const { startDebugging, stopDebugging } = await loadDebugLifecycle();
		await startDebugging(123);
		expect(stubs.debuggerOnEvent.listenerCount()).toBe(1);

		stubs.debuggerOnEvent.emit({ tabId: 123 }, 'Fetch.requestPaused', pausedParams());
		await waitUntil(() => Object.keys(getPendingInterceptions()).includes('fetch-1'));

		expect(await recorder.getActiveByTab(123)).not.toBeNull();

		await stopDebugging();

		const continueCalls = callsFor('Fetch.continueRequest');
		expect(
			continueCalls.some(
				(call) =>
					(call[2] as { requestId?: string } | undefined)?.requestId === 'fetch-1' ||
					(call[3] as { requestId?: string } | undefined)?.requestId === 'fetch-1',
			),
		).toBe(true);
		expect(getPendingInterceptions()).toEqual({});
		expect(getDebuggingStatus()).toBe(false);
		expect(stubs.debuggerOnEvent.listenerCount()).toBe(0);
		expect(await sessionStore.findActiveByTab(123)).toBeNull();
		expect(stubs.detach).toHaveBeenCalledWith({ tabId: 123 });
	});

	test('detach externo limpa pendings, timers, listener e encerra sessão de gravação', async () => {
		seedRules([breakpointRule('/api/echo')]);
		const { startDebugging, stopDebugging } = await loadDebugLifecycle();
		await startDebugging(123);

		stubs.debuggerOnEvent.emit({ tabId: 123 }, 'Fetch.requestPaused', pausedParams());
		await waitUntil(() => Object.keys(getPendingInterceptions()).includes('fetch-1'));
		expect(await recorder.getActiveByTab(123)).not.toBeNull();

		stubs.debuggerOnDetach.emit({ tabId: 123 }, 'canceled_by_user');

		await waitUntil(async () => {
			return (
				stubs.debuggerOnEvent.listenerCount() === 0 &&
				(await sessionStore.findActiveByTab(123)) === null
			);
		});

		expect(getPendingInterceptions()).toEqual({});
		expect(getDebuggingStatus()).toBe(false);
		expect(stubs.debuggerOnEvent.listenerCount()).toBe(0);
		expect(await sessionStore.findActiveByTab(123)).toBeNull();
		// stopDebugging depois do detach externo é no-op idempotente e não
		// ressuscita estado nem tenta continuar requests já retomadas pelo Chrome.
		await expect(stopDebugging()).resolves.toBe(true);
		expect(getDebuggingStatus()).toBe(false);
		expect(stubs.sendCommand.mock.calls.filter((call) => call[1] === 'Fetch.disable')).toHaveLength(
			0,
		);

		// Novo start após detach externo funciona e registra exatamente 1 listener.
		await startDebugging(123);
		expect(stubs.debuggerOnEvent.listenerCount()).toBe(1);
		expect(stubs.attach).toHaveBeenCalledTimes(2);
		expect(getDebuggingStatus()).toBe(true);
		stubs.debuggerOnEvent.emit(
			{ tabId: 123 },
			'Fetch.requestPaused',
			pausedParams({ requestId: 'fetch-2' }),
		);
		await waitUntil(() => Object.keys(getPendingInterceptions()).includes('fetch-2'));
	});

	test('falha no meio do stopDebugging limpa estado e permite novo start', async () => {
		seedRules([breakpointRule('/api/echo')]);
		const { startDebugging, stopDebugging } = await loadDebugLifecycle();
		await startDebugging(123);
		stubs.debuggerOnEvent.emit({ tabId: 123 }, 'Fetch.requestPaused', pausedParams());
		await waitUntil(() => Object.keys(getPendingInterceptions()).includes('fetch-1'));

		const defaultImpl = stubs.sendCommand.getMockImplementation();
		if (!defaultImpl) throw new Error('sendCommand mock sem implementação padrão');
		stubs.sendCommand.mockImplementation((target, method, paramsOrCallback, maybeCallback) => {
			if (method === 'Fetch.disable') {
				throw new Error('CDP failure no Fetch.disable');
			}
			return defaultImpl(target, method, paramsOrCallback, maybeCallback);
		});

		await expect(stopDebugging()).rejects.toThrow('CDP failure no Fetch.disable');

		expect(getDebuggingStatus()).toBe(false);
		expect(getPendingInterceptions()).toEqual({});
		expect(stubs.debuggerOnEvent.listenerCount()).toBe(0);
		expect(await sessionStore.findActiveByTab(123)).toBeNull();
		expect(stubs.detach).toHaveBeenCalledWith({ tabId: 123 });

		// Recuperação: o próximo start não fica preso no estado inconsistente.
		await startDebugging(123);
		expect(getDebuggingStatus()).toBe(true);
		expect(stubs.debuggerOnEvent.listenerCount()).toBe(1);
	});

	test('falha após attach no startDebugging desanexa e limpa estado parcial', async () => {
		seedRules([breakpointRule('/api/echo')]);
		const { startDebugging } = await loadDebugLifecycle();

		const defaultImpl = stubs.sendCommand.getMockImplementation();
		if (!defaultImpl) throw new Error('sendCommand mock sem implementação padrão');
		stubs.sendCommand.mockImplementation((target, method, paramsOrCallback, maybeCallback) => {
			if (method === 'Fetch.enable') {
				throw new Error('Fetch.enable falhou');
			}
			return defaultImpl(target, method, paramsOrCallback, maybeCallback);
		});

		await expect(startDebugging(123)).rejects.toThrow('Fetch.enable falhou');

		expect(stubs.attach).toHaveBeenCalledWith({ tabId: 123 }, '1.3');
		expect(stubs.detach).toHaveBeenCalledWith({ tabId: 123 });
		expect(stubs.debuggerOnEvent.listenerCount()).toBe(0);
		expect(getDebuggingStatus()).toBe(false);
		expect(await sessionStore.findActiveByTab(123)).toBeNull();
	});

	test('tabs.onRemoved da aba alvo + detach encerra sessão e marca aba como fechada', async () => {
		seedRules([breakpointRule('/api/echo')]);
		const { startDebugging } = await loadDebugLifecycle();
		sendToBackground({
			action: 'setTargetTab',
			tabId: 123,
			tabUrl: 'https://example.com/target',
			tabTitle: 'Target',
		});
		await startDebugging(123);
		expect(await recorder.getActiveByTab(123)).not.toBeNull();

		stubs.tabsOnRemoved.emit(123, { windowId: 1, isWindowClosing: false });
		stubs.debuggerOnDetach.emit({ tabId: 123 }, 'target_closed');

		await waitUntil(async () => {
			return (
				stubs.debuggerOnEvent.listenerCount() === 0 &&
				(await sessionStore.findActiveByTab(123)) === null
			);
		});

		const storage = (chrome.storage.local as unknown as { _data: Record<string, unknown> })._data;
		expect(storage.targetTabInfo).toMatchObject({ id: null, closed: true });
		expect(getDebuggingStatus()).toBe(false);
	});

	test('Network.loadingFailed poda snapshot de requestModify que não chegou ao Response stage', async () => {
		seedRules([requestModifyRule('/api/modify')]);
		const { startDebugging, requestStageEffects } = await loadDebugLifecycle();
		await startDebugging(123);
		expect(requestStageEffects.size).toBe(0);

		stubs.debuggerOnEvent.emit(
			{ tabId: 123 },
			'Fetch.requestPaused',
			pausedParams({
				requestId: 'fetch-mod',
				networkId: 'net-mod',
				request: { url: 'https://example.com/api/modify', method: 'GET', headers: {} },
			}),
		);
		await waitUntil(() => requestStageEffects.size === 1);
		expect(
			callsFor('Fetch.continueRequest').some(
				(call) =>
					(call[2] as { requestId?: string } | undefined)?.requestId === 'fetch-mod' ||
					(call[3] as { requestId?: string } | undefined)?.requestId === 'fetch-mod',
			),
		).toBe(true);

		stubs.debuggerOnEvent.emit({ tabId: 123 }, 'Network.loadingFailed', {
			requestId: 'net-mod',
			errorText: 'net::ERR_ABORTED',
		});
		expect(requestStageEffects.size).toBe(0);
	});

	test('Network.loadingFailed poda pendingInterceptions de breakpoint no Request stage', async () => {
		seedRules([breakpointRule('/api/echo')]);
		disableRecording();
		const { startDebugging } = await loadDebugLifecycle();
		await startDebugging(123);

		stubs.debuggerOnEvent.emit(
			{ tabId: 123 },
			'Fetch.requestPaused',
			pausedParams({ requestId: 'fetch-fail', networkId: 'net-fail' }),
		);
		await waitUntil(() => Object.keys(getPendingInterceptions()).includes('fetch-fail'));

		stubs.debuggerOnEvent.emit({ tabId: 123 }, 'Network.loadingFailed', {
			requestId: 'net-fail',
			errorText: 'net::ERR_ABORTED',
		});

		await waitUntil(() => Object.keys(getPendingInterceptions()).length === 0);
		expect(getPendingInterceptions()).toEqual({});
	});

	test('Network.loadingFailed poda pending de breakpoint no Response stage e marca isWaiting=false', async () => {
		seedRules([
			makeRule({
				id: 'rule-response-breakpoint',
				stage: 'response',
				matchers: [{ type: 'url', enabled: true, pattern: '/api/echo', isRegex: false }],
				actions: [{ type: 'breakpoint', enabled: true, description: 'pausa resposta' }],
			}),
		]);
		disableRecording();
		const { startDebugging } = await loadDebugLifecycle();
		stubs.sendCommand.mockImplementation(
			createDebuggerSendCommandMock((_target, method) =>
				method === 'Fetch.getResponseBody' ? { body: '{"ok":true}', base64Encoded: false } : {},
			),
		);
		await startDebugging(123);

		stubs.debuggerOnEvent.emit({ tabId: 123 }, 'Fetch.requestPaused', {
			requestId: 'fetch-resp',
			networkId: 'net-resp',
			request: { url: 'https://example.com/api/echo', method: 'GET', headers: {} },
			resourceType: 'Fetch',
			responseStatusCode: 200,
			responseStatusText: 'OK',
			responseHeaders: [{ name: 'content-type', value: 'application/json' }],
		});
		await waitUntil(() => Object.keys(getPendingInterceptions()).includes('fetch-resp'));
		expect(getPendingResponses()).toHaveProperty('fetch-resp');

		stubs.debuggerOnEvent.emit({ tabId: 123 }, 'Network.loadingFailed', {
			requestId: 'net-resp',
			errorText: 'net::ERR_ABORTED',
		});

		await waitUntil(() => Object.keys(getPendingInterceptions()).length === 0);
		expect(getPendingInterceptions()).toEqual({});
		expect(getPendingResponses()).toEqual({});
		expect((getAllRequests()['fetch-resp'] as { isWaiting?: boolean } | undefined)?.isWaiting).toBe(
			false,
		);
	});

	test('stopDebugging marca pending liberadas como isWaiting=false antes de limpar', async () => {
		seedRules([
			makeRule({
				id: 'rule-response-breakpoint-stop',
				stage: 'response',
				matchers: [{ type: 'url', enabled: true, pattern: '/api/echo', isRegex: false }],
				actions: [{ type: 'breakpoint', enabled: true, description: 'pausa resposta' }],
			}),
		]);
		disableRecording();
		const { startDebugging, stopDebugging } = await loadDebugLifecycle();
		stubs.sendCommand.mockImplementation(
			createDebuggerSendCommandMock((_target, method) =>
				method === 'Fetch.getResponseBody' ? { body: '{"ok":true}', base64Encoded: false } : {},
			),
		);
		await startDebugging(123);

		stubs.debuggerOnEvent.emit({ tabId: 123 }, 'Fetch.requestPaused', {
			requestId: 'fetch-stop',
			networkId: 'net-stop',
			request: { url: 'https://example.com/api/echo', method: 'GET', headers: {} },
			resourceType: 'Fetch',
			responseStatusCode: 200,
			responseStatusText: 'OK',
			responseHeaders: [{ name: 'content-type', value: 'application/json' }],
		});
		await waitUntil(() => Object.keys(getPendingInterceptions()).includes('fetch-stop'));

		const sendMessageMock = chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>;
		sendMessageMock.mockClear();
		await stopDebugging();

		const requestUpdated = sendMessageMock.mock.calls
			.map(
				(call) =>
					call[0] as {
						action?: string;
						requestId?: string;
						updates?: { isWaiting?: boolean };
					},
			)
			.find(
				(message) =>
					message?.action === 'requestUpdated' &&
					message.requestId === 'fetch-stop' &&
					message.updates?.isWaiting === false,
			);
		expect(requestUpdated).toBeDefined();
	});

	test('Page.frameNavigated limpa pendingInterceptions do documento anterior', async () => {
		seedRules([breakpointRule('/api/echo')]);
		disableRecording();
		const { startDebugging } = await loadDebugLifecycle();
		await startDebugging(123);

		stubs.debuggerOnEvent.emit(
			{ tabId: 123 },
			'Fetch.requestPaused',
			pausedParams({ requestId: 'fetch-nav', networkId: 'net-nav' }),
		);
		await waitUntil(() => Object.keys(getPendingInterceptions()).includes('fetch-nav'));

		stubs.debuggerOnEvent.emit({ tabId: 123 }, 'Page.frameNavigated', {
			frame: { url: 'https://example.com/next', parentId: null },
		});

		await waitUntil(() => Object.keys(getPendingInterceptions()).length === 0);
		expect(getPendingInterceptions()).toEqual({});
		await new Promise((resolve) => setTimeout(resolve, 20));
	});
});
