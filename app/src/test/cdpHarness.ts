// Harness de CDP falso para exercitar o `background.ts` REAL: carrega o módulo
// com estado limpo, dispara `Fetch.requestPaused` e registra cada comando que o
// service worker envia ao debugger. Só o Chrome é simulado — matching, pipeline,
// persistência e gravação rodam de verdade.

import { IDBFactory } from 'fake-indexeddb';
import { vi } from 'vitest';
import type { InterceptedResponse } from '@/types/intercepted';
import type { Action, Matcher, Rule, RuleStage } from '@/types/rules';
import type { Session } from '@/lib/session/types';

type Listener = (...args: any[]) => unknown;

export interface CdpCommand {
	method: string;
	params: Record<string, unknown>;
}

export interface PausedParams {
	requestId: string;
	networkId?: string;
	resourceType: string;
	request: {
		url: string;
		method: string;
		headers: Record<string, string>;
		postData?: string;
		hasPostData?: boolean;
	};
	responseStatusCode?: number;
	responseStatusText?: string;
	responseErrorReason?: string;
	responseHeaders?: Array<{ name: string; value: string }>;
}

function createEvent() {
	const listeners: Listener[] = [];
	return {
		listeners,
		addListener: (fn: Listener) => {
			if (!listeners.includes(fn)) listeners.push(fn);
		},
		removeListener: (fn: Listener) => {
			const index = listeners.indexOf(fn);
			if (index >= 0) listeners.splice(index, 1);
		},
	};
}

export function base64(input: string | Uint8Array): string {
	return Buffer.from(input as string).toString('base64');
}

export function fromBase64(input: unknown): string {
	return Buffer.from(input as string, 'base64').toString('utf8');
}

let ruleCounter = 0;
export function makeRule(stage: RuleStage, actions: Action[], matchers: Matcher[] = []): Rule {
	ruleCounter += 1;
	return {
		id: `rule-${ruleCounter}`,
		name: `rule-${ruleCounter}`,
		enabled: true,
		stage,
		matchers,
		actions,
		createdAt: 1,
		updatedAt: 1,
	};
}

export function requestPaused(overrides: Partial<PausedParams> = {}): PausedParams {
	return {
		requestId: 'r1',
		networkId: 'n1',
		resourceType: 'XHR',
		request: { url: 'https://api.test/x', method: 'GET', headers: {} },
		...overrides,
	};
}

export function responsePaused(overrides: Partial<PausedParams> = {}): PausedParams {
	return requestPaused({
		responseStatusCode: 200,
		responseStatusText: 'OK',
		responseHeaders: [{ name: 'content-type', value: 'application/json' }],
		...overrides,
	});
}

export async function bootBackground(options: {
	rules?: Rule[];
	storage?: Record<string, unknown>;
	tabId?: number;
	start?: boolean;
}) {
	const tabId = options.tabId ?? 7;
	vi.resetModules();
	globalThis.indexedDB = new IDBFactory();

	const commands: CdpCommand[] = [];
	const broadcasts: Array<Record<string, unknown>> = [];
	const responders: Record<string, (params: Record<string, unknown>) => unknown> = {};
	const attached = new Set<number>();
	const onEvent = createEvent();
	const onDetach = createEvent();
	const onMessage = createEvent();
	const onStorageChanged = createEvent();
	const data: Record<string, unknown> = { rules: options.rules ?? [], ...options.storage };

	const c = chrome as any;
	c.storage.local._data = data;
	c.storage.onChanged = onStorageChanged;
	c.storage.local.get = vi.fn((keys: string | string[], cb?: (r: unknown) => void) => {
		const out: Record<string, unknown> = {};
		for (const key of ([] as string[]).concat(keys)) if (key in data) out[key] = data[key];
		if (cb) {
			cb(out);
			return undefined;
		}
		return Promise.resolve(out);
	});
	c.debugger = {
		attach: vi.fn(async (target: { tabId: number }) => {
			if (attached.has(target.tabId)) {
				throw new Error(`Another debugger is already attached to the tab with id: ${target.tabId}`);
			}
			attached.add(target.tabId);
		}),
		detach: vi.fn(async (target: { tabId: number }) => {
			attached.delete(target.tabId);
		}),
		sendCommand: vi.fn((_target: unknown, method: string, a?: unknown, b?: unknown) => {
			const callback = (typeof a === 'function' ? a : b) as ((r?: unknown) => void) | undefined;
			const params = (typeof a === 'function' ? {} : (a ?? {})) as Record<string, unknown>;
			commands.push({ method, params });
			let result: unknown = {};
			let failure: Error | undefined;
			try {
				if (responders[method]) result = responders[method](params);
			} catch (error) {
				failure = error as Error;
			}
			if (!callback) return failure ? Promise.reject(failure) : Promise.resolve(result);
			queueMicrotask(() => {
				c.runtime.lastError = failure ? { message: failure.message } : undefined;
				callback(result);
				c.runtime.lastError = undefined;
			});
			return undefined;
		}),
		onEvent,
		onDetach,
		getTargets: vi.fn(async () => [...attached].map((id) => ({ tabId: id, attached: true }))),
	};
	c.tabs.get = vi.fn(async (id: number) => ({
		id,
		url: `https://tab${id}.test/`,
		title: `tab ${id}`,
		width: 800,
		height: 600,
	}));
	c.tabs.sendMessage = vi.fn(async () => ({}));
	c.tabs.create = vi.fn();
	c.tabs.onRemoved = createEvent();
	c.tabs.onUpdated = createEvent();
	c.runtime.onInstalled = createEvent();
	c.runtime.onStartup = createEvent();
	c.runtime.onMessage = onMessage;
	c.runtime.getURL = (path: string) => `chrome-extension://test/${path}`;
	c.runtime.lastError = undefined;
	c.runtime.sendMessage = vi.fn(async (message: Record<string, unknown>) => {
		broadcasts.push(message);
		return {};
	});
	c.action = { onClicked: createEvent() };

	responders['Fetch.getResponseBody'] = () => ({ body: base64('{"real":1}'), base64Encoded: true });

	const background = await import('@/entrypoints/background');
	const { startDebugging, stopDebugging } = await import('@/entrypoints/debugLifecycle');
	const { recorder } = await import('@/lib/session/recorder');

	/** Envia uma mensagem da UI e devolve a resposta do handler. */
	function send<T = Record<string, unknown>>(message: Record<string, unknown>): Promise<T> {
		return new Promise((resolve) => {
			for (const listener of onMessage.listeners) {
				listener(message, {}, resolve as (r: unknown) => void);
			}
		});
	}

	/** Dispara um evento CDP e espera o processamento assentar. */
	async function emit(method: string, params: unknown, sourceTabId = tabId): Promise<void> {
		for (const listener of [...onEvent.listeners]) {
			listener({ tabId: sourceTabId }, method, params);
		}
		await settle();
	}

	/** Última versão conhecida de cada request, como a UI a veria. */
	function history(): Record<string, InterceptedResponse> {
		const out: Record<string, InterceptedResponse> = {};
		for (const message of broadcasts) {
			const id = message.requestId as string;
			if (message.action === 'newRequest') out[id] = message.request as InterceptedResponse;
			if (message.action === 'requestUpdated' && out[id]) {
				out[id] = { ...out[id], ...(message.updates as Partial<InterceptedResponse>) };
			}
		}
		return out;
	}

	async function changeRules(next: Rule[]): Promise<void> {
		const oldValue = data.rules;
		data.rules = next;
		for (const listener of onStorageChanged.listeners) {
			listener({ rules: { oldValue, newValue: next } }, 'local');
		}
		await settle();
	}

	async function session(): Promise<Session | null> {
		await settle();
		return recorder.getActiveByTab(tabId);
	}

	if (options.start !== false) {
		await startDebugging(tabId);
		await settle();
	}

	return {
		tabId,
		background,
		startDebugging,
		stopDebugging,
		recorder,
		data,
		commands,
		broadcasts,
		responders,
		onDetach,
		attached,
		send,
		emit,
		paused: (params: PausedParams) => emit('Fetch.requestPaused', params),
		history,
		changeRules,
		session,
		/** Comandos `Fetch.*` que decidem o destino das requests, na ordem. */
		releases: () =>
			commands.filter((cmd) =>
				['Fetch.continueRequest', 'Fetch.fulfillRequest', 'Fetch.failRequest'].includes(cmd.method),
			),
	};
}

export type BackgroundHarness = Awaited<ReturnType<typeof bootBackground>>;

/** Espera promessas e timers curtos assentarem. */
export function settle(ms = 25): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
