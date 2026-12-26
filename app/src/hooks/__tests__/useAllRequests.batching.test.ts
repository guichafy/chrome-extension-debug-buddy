import { act, cleanup, renderHook } from '@testing-library/react';
import { useEffect } from 'react';
import { useAllRequests } from '../useAllRequests';
import { indexedDBService } from '@/lib/indexedDB';
import type { InterceptedResponse } from '@/types/intercepted';

vi.mock('@/lib/indexedDB', () => ({
	indexedDBService: {
		init: vi.fn().mockResolvedValue(undefined),
		getAllRequests: vi.fn().mockResolvedValue({}),
		getRequest: vi.fn(),
	},
}));

const request: InterceptedResponse = {
	url: 'https://example.test/dados',
	method: 'GET',
	status: 200,
	statusText: 'OK',
	headers: {},
	type: 'Fetch',
	timestamp: 1,
	body: 'conteúdo integral',
};

type Listener = (message: unknown) => void;
const listeners = new Set<Listener>();
function emit(message: unknown) {
	act(() => {
		for (const listener of listeners) listener(message);
	});
}

async function mount() {
	const snapshots: Record<string, InterceptedResponse>[] = [];
	const hook = renderHook(() => {
		const result = useAllRequests();
		useEffect(() => {
			snapshots.push(result.allRequests);
		}, [result.allRequests]);
		return result;
	});
	await act(async () => {});
	snapshots.length = 0;
	return { ...hook, snapshots };
}

beforeEach(() => {
	vi.useFakeTimers();
	listeners.clear();
	vi.mocked(indexedDBService.getAllRequests).mockResolvedValue({ existing: request });
	vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation((listener) => {
		listeners.add(listener as Listener);
	});
	vi.mocked(chrome.runtime.onMessage.removeListener).mockImplementation((listener) => {
		listeners.delete(listener as Listener);
	});
	vi.mocked(
		chrome.runtime.sendMessage as (...args: unknown[]) => Promise<unknown>,
	).mockResolvedValue({ success: true });
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.clearAllMocks();
});

test('agrupa commits em janela limitada mesmo com updates contínuos', async () => {
	const { result, snapshots } = await mount();
	for (let duration = 1; duration <= 5; duration++) {
		emit({ action: 'requestUpdated', requestId: 'existing', updates: { duration } });
		act(() => vi.advanceTimersByTime(10));
	}
	expect(snapshots).toHaveLength(1);
	expect(result.current.allRequests.existing.duration).toBe(5);
	for (let duration = 6; duration <= 10; duration++) {
		emit({ action: 'requestUpdated', requestId: 'existing', updates: { duration } });
		act(() => vi.advanceTimersByTime(10));
	}
	expect(snapshots).toHaveLength(2);
	expect(result.current.allRequests.existing.duration).toBe(10);
});

test('preserva ordem de criação, patches e substituição sem perder outras requests', async () => {
	const { result, snapshots } = await mount();
	emit({ action: 'requestUpdated', requestId: 'new', updates: { status: 404 } });
	emit({ action: 'newRequest', requestId: 'new', request });
	emit({ action: 'requestUpdated', requestId: 'new', updates: { duration: 10, status: 201 } });
	emit({ action: 'requestUpdated', requestId: 'new', updates: { duration: 20 } });
	emit({ action: 'newRequest', requestId: 'replaced', request });
	emit({ action: 'requestUpdated', requestId: 'replaced', updates: { duration: 30 } });
	emit({ action: 'newRequest', requestId: 'replaced', request: { ...request, body: 'novo' } });
	act(() => vi.advanceTimersByTime(50));
	expect(snapshots).toHaveLength(1);
	expect(result.current.allRequests).toEqual({
		existing: request,
		new: { ...request, status: 201, duration: 20 },
		replaced: { ...request, body: 'novo' },
	});
	expect(result.current.allRequests.existing).toBe(request);
});

test('limpar cancela o lote antigo sem ressuscitar requests e aceita novas capturas', async () => {
	const { result } = await mount();
	emit({ action: 'newRequest', requestId: 'old', request });
	await act(async () => {
		await result.current.clearAllRequests();
	});
	act(() => vi.advanceTimersByTime(50));
	expect(result.current.allRequests).toEqual({});
	emit({ action: 'newRequest', requestId: 'new', request });
	act(() => vi.advanceTimersByTime(50));
	expect(result.current.allRequests).toEqual({ new: request });
});

test('desmontar cancela timer e remove listener sem executar commits atrasados', async () => {
	const { unmount, snapshots } = await mount();
	emit({ action: 'newRequest', requestId: 'new', request });
	expect(vi.getTimerCount()).toBe(1);
	unmount();
	expect(vi.getTimerCount()).toBe(0);
	expect(listeners.size).toBe(0);
	act(() => vi.advanceTimersByTime(50));
	expect(snapshots).toHaveLength(0);
});

function deferRead() {
	let resolve!: (requests: Record<string, InterceptedResponse>) => void;
	const pending = new Promise<Record<string, InterceptedResponse>>((done) => {
		resolve = done;
	});
	vi.mocked(indexedDBService.getAllRequests).mockReturnValueOnce(pending);
	return resolve;
}

test('reaplica criações e patches durante a leitura, inclusive os já renderizados', async () => {
	const { result } = await mount();
	const finish = deferRead();
	await act(async () => {
		void result.current.loadAllRequests();
	});
	emit({ action: 'newRequest', requestId: 'live', request });
	emit({ action: 'requestUpdated', requestId: 'existing', updates: { duration: 17 } });
	emit({ action: 'requestUpdated', requestId: 'dbOnly', updates: { status: 201 } });
	act(() => vi.advanceTimersByTime(50));
	emit({ action: 'requestUpdated', requestId: 'live', updates: { duration: 30 } });
	await act(async () => finish({ existing: request, dbOnly: request }));
	expect(result.current.allRequests).toEqual({
		existing: { ...request, duration: 17 },
		dbOnly: { ...request, status: 201 },
		live: { ...request, duration: 30 },
	});
});

test('leitura antiga não substitui a mais recente nem restaura registros após limpeza', async () => {
	const { result } = await mount();
	const first = deferRead();
	await act(async () => {
		void result.current.loadAllRequests();
	});
	emit({ action: 'newRequest', requestId: 'live', request });
	act(() => vi.advanceTimersByTime(50));
	vi.mocked(indexedDBService.getAllRequests).mockResolvedValueOnce({ latest: request });
	await act(async () => {
		await result.current.loadAllRequests();
	});
	await act(async () => first({ obsolete: request }));
	expect(result.current.allRequests).toEqual({ latest: request, live: request });
	const last = deferRead();
	await act(async () => {
		void result.current.loadAllRequests();
	});
	await act(async () => {
		await result.current.clearAllRequests();
	});
	await act(async () => last({ latest: request }));
	expect(result.current.allRequests).toEqual({});
	expect(result.current.loading).toBe(false);
});

test('expõe erro de inicialização e permite nova tentativa', async () => {
	vi.mocked(indexedDBService.init).mockRejectedValueOnce(new Error('não abriu'));
	const { result } = await mount();
	expect(result.current.loading).toBe(false);
	expect(result.current.historyError).toEqual({ operation: 'readHistory', error: 'não abriu' });
	await act(async () => {
		await result.current.loadAllRequests();
	});
	expect(result.current.allRequests.existing).toEqual(request);
	expect(result.current.historyError).toBeNull();
});

test('leitura recusada mantém histórico e separa erro de detalhe de registro ausente', async () => {
	const { result } = await mount();
	vi.mocked(indexedDBService.getAllRequests).mockRejectedValueOnce(new Error('leitura falhou'));
	await act(async () => {
		await result.current.loadAllRequests();
	});
	expect(result.current.historyError).toEqual({
		operation: 'readHistory',
		error: 'leitura falhou',
	});
	expect(result.current.allRequests.existing).toEqual(request);
	vi.mocked(indexedDBService.getRequest).mockRejectedValueOnce(new Error('detalhe falhou'));
	await act(async () => {
		await expect(result.current.getRequestDetails('other')).rejects.toThrow('detalhe falhou');
	});
	expect(result.current.historyError).toEqual({
		operation: 'readDetails',
		error: 'detalhe falhou',
	});
	vi.mocked(indexedDBService.getRequest).mockResolvedValueOnce(null);
	await act(async () => {
		await expect(result.current.getRequestDetails('other')).resolves.toBeNull();
	});
	expect(result.current.historyError).toBeNull();
});

test.each([
	{ success: false, error: 'recusado' },
	undefined,
	{ success: 'true' },
	new Error('offline'),
])('limpeza sem confirmação preserva seleção e lote pendente (%j)', async (reply) => {
	const { result } = await mount();
	await act(async () => {
		await result.current.getRequestDetails('existing');
	});
	emit({ action: 'newRequest', requestId: 'live', request });
	const send = vi.mocked(chrome.runtime.sendMessage as (...args: unknown[]) => Promise<unknown>);
	if (reply instanceof Error) send.mockRejectedValueOnce(reply);
	else send.mockResolvedValueOnce(reply);
	await act(async () => {
		expect(await result.current.clearAllRequests()).toBe(false);
	});
	act(() => vi.advanceTimersByTime(50));
	expect(result.current.historyError?.operation).toBe('clearHistory');
	expect(result.current.allRequests).toEqual({ existing: request, live: request });
	expect(result.current.currentRequestId).toBe('existing');
});

test('preserva capturas recebidas enquanto aguarda a confirmação da limpeza', async () => {
	const { result } = await mount();
	let confirm!: () => void;
	vi.mocked(
		chrome.runtime.sendMessage as (...args: unknown[]) => Promise<unknown>,
	).mockReturnValueOnce(
		new Promise((resolve) => {
			confirm = () => resolve({ success: true });
		}),
	);
	const clear = result.current.clearAllRequests();
	emit({ action: 'newRequest', requestId: 'live', request });
	act(() => vi.advanceTimersByTime(50));
	emit({ action: 'requestUpdated', requestId: 'live', updates: { duration: 13 } });
	await act(async () => {
		confirm();
		await clear;
	});
	expect(result.current.allRequests).toEqual({ live: { ...request, duration: 13 } });
});
