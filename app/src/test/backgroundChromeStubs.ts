import { vi } from 'vitest';
import {
	type ChromeEventMock,
	createChromeEventMock,
	createDebuggerSendCommandMock,
} from './chromeEventMock';

export interface BackgroundChromeStubs {
	debuggerOnEvent: ChromeEventMock<[chrome.debugger.Debuggee, string, unknown]>;
	debuggerOnDetach: ChromeEventMock<[chrome.debugger.Debuggee, string]>;
	tabsOnRemoved: ChromeEventMock<[number, unknown]>;
	tabsOnUpdated: ChromeEventMock<[number, unknown, unknown]>;
	runtimeOnMessage: ChromeEventMock<[unknown, unknown, (response?: unknown) => void]>;
	storageOnChanged: ChromeEventMock<[unknown, string]>;
	attach: ReturnType<typeof vi.fn>;
	detach: ReturnType<typeof vi.fn>;
	sendCommand: ReturnType<typeof createDebuggerSendCommandMock>;
	getTargets: ReturnType<typeof vi.fn>;
	actionOnClicked: ChromeEventMock<[]>;
}

// Instala stubs de `chrome.*` usados pelo background com listeners reais
// (registry + emit), permitindo testar detach externo, tabs.onRemoved etc.
export function installBackgroundChromeStubs(): BackgroundChromeStubs {
	const debuggerOnEvent = createChromeEventMock<[chrome.debugger.Debuggee, string, unknown]>();
	const debuggerOnDetach = createChromeEventMock<[chrome.debugger.Debuggee, string]>();
	const tabsOnRemoved = createChromeEventMock<[number, unknown]>();
	const tabsOnUpdated = createChromeEventMock<[number, unknown, unknown]>();
	const runtimeOnMessage =
		createChromeEventMock<[unknown, unknown, (response?: unknown) => void]>();
	const storageOnChanged = createChromeEventMock<[unknown, string]>();
	const attach = vi.fn(async () => undefined);
	const detach = vi.fn(async () => undefined);
	const sendCommand = createDebuggerSendCommandMock();
	const getTargets = vi.fn(async () => []);

	(chrome as unknown as { debugger: unknown }).debugger = {
		attach,
		detach,
		sendCommand,
		onEvent: debuggerOnEvent,
		onDetach: debuggerOnDetach,
		getTargets,
	};
	(chrome.tabs as unknown as { get: unknown }).get = vi.fn(async (id: number) => ({
		id,
		url: `https://example.com/tab${id}`,
		width: 800,
		height: 600,
	}));
	chrome.tabs.sendMessage = vi.fn(async () => ({})) as never;
	(chrome.tabs as unknown as { onRemoved: unknown }).onRemoved = tabsOnRemoved;
	(chrome.tabs as unknown as { onUpdated: unknown }).onUpdated = tabsOnUpdated;
	(chrome.runtime as unknown as { onInstalled: unknown }).onInstalled = createChromeEventMock();
	(chrome.runtime as unknown as { onStartup: unknown }).onStartup = createChromeEventMock();
	(chrome.runtime as unknown as { getURL: unknown }).getURL = vi.fn(
		(p: string) => `chrome-extension://test/${p}`,
	);
	(chrome.runtime as unknown as { onMessage: unknown }).onMessage = runtimeOnMessage;
	(chrome.storage as unknown as { onChanged: unknown }).onChanged = storageOnChanged;

	// `action.onClicked` ganha listener próprio para que testes possam capturar
	// o handler registrado sem coletar listeners de outros eventos.
	const actionOnClicked = createChromeEventMock<[]>();
	(chrome as unknown as { action: unknown }).action = {
		onClicked: actionOnClicked,
	};
	// chrome.tabs.create é usado pelo handler de action.onClicked para abrir a
	// janela do interceptor. Stub que invoca callback sincronamente.
	(chrome.tabs as unknown as { create: unknown }).create = vi.fn(
		(_opts: unknown, cb?: (tab: { id: number }) => void) => {
			if (cb) cb({ id: 4242 });
		},
	);

	return {
		debuggerOnEvent,
		debuggerOnDetach,
		tabsOnRemoved,
		tabsOnUpdated,
		runtimeOnMessage,
		storageOnChanged,
		attach,
		detach,
		sendCommand,
		getTargets,
		actionOnClicked,
	};
}
