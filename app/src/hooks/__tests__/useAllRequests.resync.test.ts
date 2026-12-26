import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { indexedDBService } from '@/lib/indexedDB';
import { type ChromeEventMock, createChromeEventMock } from '@/test/chromeEventMock';
import type { InterceptedResponse } from '@/types/intercepted';
import { useAllRequests } from '../useAllRequests';

vi.mock('@/lib/indexedDB', () => ({
	indexedDBService: {
		init: vi.fn().mockResolvedValue(undefined),
		getAllRequests: vi.fn().mockResolvedValue({}),
	},
}));

const makeReq = (url: string, status = 200): InterceptedResponse => ({
	url,
	method: 'GET',
	status,
	statusText: 'OK',
	headers: {},
	type: 'Fetch',
	timestamp: 1,
	body: '{}',
});

function setVisibility(state: 'visible' | 'hidden') {
	Object.defineProperty(document, 'visibilityState', {
		value: state,
		configurable: true,
	});
}

function tabsOnActivatedMock(): ChromeEventMock<[chrome.tabs.OnActivatedInfo]> {
	return chrome.tabs.onActivated as unknown as ChromeEventMock<[chrome.tabs.OnActivatedInfo]>;
}

function windowsOnFocusChangedMock(): ChromeEventMock<[number]> {
	return chrome.windows.onFocusChanged as unknown as ChromeEventMock<[number]>;
}

async function mountHook() {
	const hook = renderHook(() => useAllRequests());
	// Deixa init(), getCurrent() e o reload inicial assentarem.
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
	vi.mocked(indexedDBService.getAllRequests).mockClear();
	return hook;
}

describe('useAllRequests — resync em visibilitychange, focus, abas e janelas', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		setVisibility('visible');
		vi.mocked(indexedDBService.init).mockResolvedValue(true);
		vi.mocked(indexedDBService.getAllRequests).mockResolvedValue({
			initial: makeReq('https://example.test/initial'),
		});
		vi.mocked(chrome.windows.getCurrent as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42 });
		vi.mocked(
			chrome.runtime.sendMessage as (...args: unknown[]) => Promise<unknown>,
		).mockResolvedValue({ success: true });
		(chrome.tabs as unknown as { onActivated: unknown }).onActivated = createChromeEventMock();
		(chrome.windows as unknown as { onFocusChanged: unknown }).onFocusChanged =
			createChromeEventMock();
	});

	afterEach(() => {
		cleanup();
		setVisibility('visible');
		vi.useRealTimers();
		vi.clearAllMocks();
	});

	test('visibilitychange para visible ressincroniza; hidden não dispara leitura', async () => {
		const { result } = await mountHook();
		const updated = { synced: makeReq('https://example.test/vis', 201) };
		vi.mocked(indexedDBService.getAllRequests).mockResolvedValue(updated);

		setVisibility('hidden');
		act(() => {
			document.dispatchEvent(new Event('visibilitychange'));
			vi.advanceTimersByTime(100);
		});
		expect(indexedDBService.getAllRequests).not.toHaveBeenCalled();

		setVisibility('visible');
		await act(async () => {
			document.dispatchEvent(new Event('visibilitychange'));
			await vi.advanceTimersByTimeAsync(50);
		});
		expect(indexedDBService.getAllRequests).toHaveBeenCalledTimes(1);
		expect(result.current.allRequests).toEqual(updated);
	});

	test('window.focus ressincroniza quando documento está visível (Side Panel sem visibilitychange)', async () => {
		const { result } = await mountHook();
		const updated = { synced: makeReq('https://example.test/focus', 202) };
		vi.mocked(indexedDBService.getAllRequests).mockResolvedValue(updated);

		await act(async () => {
			window.dispatchEvent(new Event('focus'));
			await vi.advanceTimersByTimeAsync(50);
		});
		expect(indexedDBService.getAllRequests).toHaveBeenCalledTimes(1);
		expect(result.current.allRequests).toEqual(updated);
	});

	test('chrome.windows.onFocusChanged ressincroniza apenas para a janela atual e quando visível', async () => {
		const { result } = await mountHook();
		const updated = { synced: makeReq('https://example.test/win', 203) };
		vi.mocked(indexedDBService.getAllRequests).mockResolvedValue(updated);

		// Outra janela ou WINDOW_ID_NONE não devem disparar leitura.
		await act(async () => {
			windowsOnFocusChangedMock().emit(chrome.windows.WINDOW_ID_NONE);
			windowsOnFocusChangedMock().emit(999);
			await vi.advanceTimersByTimeAsync(100);
		});
		expect(indexedDBService.getAllRequests).not.toHaveBeenCalled();

		// Janela atual mas documento oculto (ex.: minimizada restaurando) espera visibilitychange.
		setVisibility('hidden');
		await act(async () => {
			windowsOnFocusChangedMock().emit(42);
			await vi.advanceTimersByTimeAsync(100);
		});
		expect(indexedDBService.getAllRequests).not.toHaveBeenCalled();

		// Janela atual visível (alternância entre janelas sem minimizar) ressincroniza.
		setVisibility('visible');
		await act(async () => {
			windowsOnFocusChangedMock().emit(42);
			await vi.advanceTimersByTimeAsync(50);
		});
		expect(indexedDBService.getAllRequests).toHaveBeenCalledTimes(1);
		expect(result.current.allRequests).toEqual(updated);
	});

	test('chrome.tabs.onActivated ressincroniza para troca de aba na janela atual enquanto visível', async () => {
		const { result } = await mountHook();
		const updated = { synced: makeReq('https://example.test/tab', 204) };
		vi.mocked(indexedDBService.getAllRequests).mockResolvedValue(updated);

		// Aba em outra janela é ignorada.
		await act(async () => {
			tabsOnActivatedMock().emit({ tabId: 10, windowId: 999 });
			await vi.advanceTimersByTimeAsync(100);
		});
		expect(indexedDBService.getAllRequests).not.toHaveBeenCalled();

		// Em aba regular oculta (options.html em background), troca de outra aba não dispara scan.
		setVisibility('hidden');
		await act(async () => {
			tabsOnActivatedMock().emit({ tabId: 11, windowId: 42 });
			await vi.advanceTimersByTimeAsync(100);
		});
		expect(indexedDBService.getAllRequests).not.toHaveBeenCalled();

		// Side Panel permanece visible ao alternar abas na mesma janela: ressincroniza.
		setVisibility('visible');
		await act(async () => {
			tabsOnActivatedMock().emit({ tabId: 12, windowId: 42 });
			await vi.advanceTimersByTimeAsync(50);
		});
		expect(indexedDBService.getAllRequests).toHaveBeenCalledTimes(1);
		expect(result.current.allRequests).toEqual(updated);
	});

	test('rajada simultânea de visibilitychange + focus + window + tab coalesça em uma única leitura IDB', async () => {
		await mountHook();

		await act(async () => {
			document.dispatchEvent(new Event('visibilitychange'));
			window.dispatchEvent(new Event('focus'));
			windowsOnFocusChangedMock().emit(42);
			tabsOnActivatedMock().emit({ tabId: 12, windowId: 42 });
			await vi.advanceTimersByTimeAsync(50);
		});

		expect(indexedDBService.getAllRequests).toHaveBeenCalledTimes(1);
	});

	test('resync que chega durante leitura IDB em voo sobrepõe a leitura obsoleta', async () => {
		const { result } = await mountHook();
		let resolveFirst!: (v: Record<string, InterceptedResponse>) => void;
		const firstRead = new Promise<Record<string, InterceptedResponse>>((resolve) => {
			resolveFirst = resolve;
		});
		const secondData = { latest: makeReq('https://example.test/latest', 206) };
		vi.mocked(indexedDBService.getAllRequests)
			.mockImplementationOnce(() => firstRead)
			.mockResolvedValueOnce(secondData);

		await act(async () => {
			window.dispatchEvent(new Event('focus'));
			await vi.advanceTimersByTimeAsync(50);
		});
		expect(indexedDBService.getAllRequests).toHaveBeenCalledTimes(1);

		// Novo gatilho enquanto a primeira leitura ainda não terminou inicia leitura mais recente.
		await act(async () => {
			tabsOnActivatedMock().emit({ tabId: 13, windowId: 42 });
			await vi.advanceTimersByTimeAsync(50);
		});
		expect(indexedDBService.getAllRequests).toHaveBeenCalledTimes(2);
		expect(result.current.allRequests).toEqual(secondData);

		// Quando a leitura antiga enfim resolve, ela é descartada e não sobrescreve o estado novo.
		await act(async () => {
			resolveFirst({ stale: makeReq('https://example.test/stale', 200) });
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(result.current.allRequests).toEqual(secondData);
	});

	test('desmontar cancela timer de resync e remove listeners de abas e janelas', async () => {
		const { unmount } = await mountHook();
		expect(tabsOnActivatedMock().listenerCount()).toBe(1);
		expect(windowsOnFocusChangedMock().listenerCount()).toBe(1);

		act(() => {
			window.dispatchEvent(new Event('focus'));
		});
		expect(vi.getTimerCount()).toBe(1);

		unmount();
		expect(vi.getTimerCount()).toBe(0);
		expect(tabsOnActivatedMock().listenerCount()).toBe(0);
		expect(windowsOnFocusChangedMock().listenerCount()).toBe(0);

		await act(async () => {
			await vi.advanceTimersByTimeAsync(100);
		});
		expect(indexedDBService.getAllRequests).not.toHaveBeenCalled();
	});
});
