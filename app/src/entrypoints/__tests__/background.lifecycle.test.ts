import { recorder } from '@/lib/session/recorder';
import { setRecordingDisabled } from '@/lib/session/recordingPreference';
import { _resetForTests, sessionStore } from '@/lib/session/storage';
import { installBackgroundChromeStubs } from '@/test/backgroundChromeStubs';
import type { InterceptedResponse } from '@/types/intercepted';

// Stubs de APIs do chrome que o background.ts toca em side-effect (ao importar).
// Precisam ser instalados ANTES do dynamic import — caso contrário o módulo
// dispara TypeError em chamadas como `chrome.action.onClicked.addListener`.
function installChromeStubs() {
	installBackgroundChromeStubs();
}

describe('lifecycle binding (background)', () => {
	beforeEach(async () => {
		recorder._resetLimitsForTests();
		_resetForTests();
		await sessionStore.clear();
		(chrome.storage.local as unknown as { _data: Record<string, unknown> })._data = {};
		installChromeStubs();
		// `broadcastRecordingState` chama `chrome.runtime.sendMessage(...).catch(...)`,
		// então o mock precisa devolver um thenable — `vi.fn()` puro retorna undefined
		// e quebra o `.catch`. Cada teste sobrescreve para um Promise resolvido.
		(chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>).mockImplementation(
			async () => ({}),
		);
		// Reset module cache para que cada teste re-importe background com state limpo.
		vi.resetModules();
	});

	test('startDebugging inicia gravacao quando recordingDisabled=false', async () => {
		await import('../background');
		const { startDebugging } = await import('../debugLifecycle');
		await startDebugging(123);
		const session = await sessionStore.findActiveByTab(123);
		expect(session).not.toBeNull();
		expect(session!.endedAt).toBeNull();
	});

	test('startDebugging broadcasta recordingStateChanged via runtime.sendMessage (sidepanel reach)', async () => {
		const sendMessageMock = chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>;
		sendMessageMock.mockClear();
		await import('../background');
		const { startDebugging } = await import('../debugLifecycle');
		await startDebugging(321);
		const calls = sendMessageMock.mock.calls.map((c) => c[0] as Record<string, unknown>);
		const recordingBroadcast = calls.find(
			(c) => c?.action === 'recordingStateChanged' && c?.active === true,
		);
		expect(recordingBroadcast).toBeDefined();
		expect(recordingBroadcast).toMatchObject({
			action: 'recordingStateChanged',
			tabId: 321,
			active: true,
		});
		expect(typeof (recordingBroadcast as { sessionId?: unknown }).sessionId).toBe('string');
	});

	test('startDebugging NAO inicia gravacao quando recordingDisabled=true', async () => {
		await setRecordingDisabled(true);
		await import('../background');
		const { startDebugging } = await import('../debugLifecycle');
		await startDebugging(124);
		const session = await sessionStore.findActiveByTab(124);
		expect(session).toBeNull();
	});

	test('stopDebugging encerra gravacao ativa', async () => {
		await import('../background');
		const { startDebugging, stopDebugging } = await import('../debugLifecycle');
		await startDebugging(125);
		const before = await sessionStore.findActiveByTab(125);
		expect(before).not.toBeNull();
		await stopDebugging();
		const after = await sessionStore.findActiveByTab(125);
		expect(after).toBeNull(); // findActiveByTab retorna null pra sessões com endedAt setado
	});

	test('auto-start faz rollback da sessao se Runtime.enable falha', async () => {
		// Substitui o sendCommand stub padrão por um que falha em Runtime.enable.
		// Ordem real em startDebugging: Network.enable, Page.enable, Fetch.enable,
		// e (em tryAutoStartRecording) Runtime.enable, Log.enable. Como Page.enable
		// está num try/catch interno, a falha em Runtime.enable não compromete os
		// enable anteriores — somente abate o auto-start.
		const sendCommand = chrome.debugger.sendCommand as unknown as ReturnType<typeof vi.fn>;
		sendCommand.mockImplementation(async (_target: unknown, cmd: string) => {
			if (cmd === 'Runtime.enable') {
				throw new Error('Debugger detached');
			}
			return {};
		});
		await import('../background');
		const { startDebugging } = await import('../debugLifecycle');
		await startDebugging(200);
		// Sessão foi criada por startSession e depois encerrada via rollback —
		// findActiveByTab retorna null porque endedAt foi setado.
		const session = await sessionStore.findActiveByTab(200);
		expect(session).toBeNull();
	});
});

describe('persistRequest / patchRequest broadcast ordering', () => {
	beforeEach(async () => {
		recorder._resetLimitsForTests();
		_resetForTests();
		await sessionStore.clear();
		(chrome.storage.local as unknown as { _data: Record<string, unknown> })._data = {};
		installChromeStubs();
		(chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>).mockImplementation(
			async () => ({}),
		);
		vi.resetModules();
	});

	function makeRequest(): InterceptedResponse {
		return {
			url: 'https://example.com/api',
			method: 'GET',
			status: 200,
			statusText: 'OK',
			headers: {},
			type: 'xhr',
			timestamp: Date.now(),
		};
	}

	// Dispara o handler de chrome.action.onClicked (registrado durante o
	// import do background) para popular interceptorTabId — necessário para
	// que broadcastToUI realmente chame chrome.tabs.sendMessage.
	function primeInterceptorTab(): void {
		const addListenerMock = chrome.action.onClicked.addListener as unknown as ReturnType<
			typeof vi.fn
		>;
		const calls = addListenerMock.mock.calls;
		const handler = calls.length > 0 ? (calls[calls.length - 1][0] as () => void) : undefined;
		if (!handler) throw new Error('chrome.action.onClicked listener não registrado');
		handler();
	}

	test('persistRequest broadcasta newRequest ANTES de aguardar saveRequest', async () => {
		await import('../background');
		const { persistRequest } = await import('../requestPersistence');
		// Importa a MESMA instância de indexedDBService que background.ts usa
		// (após vi.resetModules() o registry é fresh — não dá pra usar o import
		// estático no topo do arquivo).
		const { indexedDBService } = await import('@/lib/indexedDB');
		primeInterceptorTab();

		// Promise pendente — saveRequest fica travada até resolveSave().
		let resolveSave: (v: boolean) => void = () => {};
		const savePending = new Promise<boolean>((resolve) => {
			resolveSave = resolve;
		});
		const saveSpy = vi.spyOn(indexedDBService, 'saveRequest').mockImplementation(() => savePending);

		// chrome.tabs.sendMessage é o caminho real de broadcastToUI.
		const sendMessageSpy = chrome.tabs.sendMessage as unknown as ReturnType<typeof vi.fn>;
		sendMessageSpy.mockClear();

		const promise = persistRequest('req-broadcast-first', makeRequest());

		// Antes de qualquer microtask resolver, broadcast já deve ter sido chamado.
		// saveRequest também — mas a promise dele ainda não resolveu.
		await Promise.resolve();
		expect(sendMessageSpy).toHaveBeenCalledTimes(1);
		const broadcastCall = sendMessageSpy.mock.calls[0];
		expect(broadcastCall[1]).toMatchObject({
			action: 'newRequest',
			requestId: 'req-broadcast-first',
		});
		expect(saveSpy).toHaveBeenCalledTimes(1);

		// Verificação central: broadcast foi invocado ANTES de saveRequest.
		const broadcastOrder = sendMessageSpy.mock.invocationCallOrder[0];
		const saveOrder = saveSpy.mock.invocationCallOrder[0];
		expect(broadcastOrder).toBeLessThan(saveOrder);

		resolveSave(true);
		await promise;
		saveSpy.mockRestore();
	});

	test('patchRequest broadcasta requestUpdated ANTES de aguardar saveRequest', async () => {
		await import('../background');
		const { persistRequest, patchRequest } = await import('../requestPersistence');
		const { indexedDBService } = await import('@/lib/indexedDB');
		primeInterceptorTab();

		// Pré-popula allRequests via persistRequest com save resolvendo imediato.
		const initialSaveSpy = vi.spyOn(indexedDBService, 'saveRequest').mockResolvedValue(true);
		await persistRequest('req-patch', makeRequest());
		initialSaveSpy.mockRestore();

		const sendMessageSpy = chrome.tabs.sendMessage as unknown as ReturnType<typeof vi.fn>;
		sendMessageSpy.mockClear();

		// Agora trava saveRequest pra observar ordem do patch.
		let resolveSave: (v: boolean) => void = () => {};
		const savePending = new Promise<boolean>((resolve) => {
			resolveSave = resolve;
		});
		const saveSpy = vi.spyOn(indexedDBService, 'saveRequest').mockImplementation(() => savePending);

		const promise = patchRequest('req-patch', { duration: 123 });

		await Promise.resolve();
		expect(sendMessageSpy).toHaveBeenCalled();
		const broadcastCall = sendMessageSpy.mock.calls[0];
		expect(broadcastCall[1]).toMatchObject({
			action: 'requestUpdated',
			requestId: 'req-patch',
			updates: { duration: 123 },
		});
		expect(saveSpy).toHaveBeenCalledTimes(1);

		const broadcastOrder = sendMessageSpy.mock.invocationCallOrder[0];
		const saveOrder = saveSpy.mock.invocationCallOrder[0];
		expect(broadcastOrder).toBeLessThan(saveOrder);

		resolveSave(true);
		await promise;
		saveSpy.mockRestore();
	});
});

describe('falha no auto-stop da gravação', () => {
	test('persiste o encerramento mesmo se o primeiro stop falhar e permite gravar de novo', async () => {
		const { bootBackground } = await import('@/test/cdpHarness');
		const bg = await bootBackground({});
		const session = await bg.session();
		if (!session) throw new Error('Sessão não iniciada');
		const { sessionStore } = await import('@/lib/session/storage');
		vi.spyOn(bg.recorder, 'stopSession').mockRejectedValueOnce(new Error('falha transitória'));
		await bg.stopDebugging();
		expect(bg.attached.size).toBe(0);
		expect((await sessionStore.get(session.id))?.endedAt).toEqual(expect.any(Number));
		expect(await bg.session()).toBeNull();
		expect(bg.broadcasts).toContainEqual(
			expect.objectContaining({
				action: 'recordingStateChanged',
				active: false,
				sessionId: session.id,
			}),
		);
		await bg.startDebugging(bg.tabId);
		expect(await bg.session()).toMatchObject({
			id: expect.not.stringMatching(session.id),
			endedAt: null,
		});
	});

	test('falha persistente de escrita chega ao chamador mesmo após o detach', async () => {
		const { bootBackground } = await import('@/test/cdpHarness');
		const bg = await bootBackground({});
		const { sessionStore } = await import('@/lib/session/storage');
		const session = await bg.session();
		if (!session) throw new Error('Sessão não iniciada');
		const put = vi.spyOn(sessionStore, 'put').mockRejectedValue(new Error('sem espaço'));
		expect(await bg.send({ action: 'stopDebugging' })).toMatchObject({
			success: false,
			error: expect.stringContaining('sem espaço'),
		});
		expect(bg.attached.size).toBe(0);
		expect(bg.broadcasts).not.toContainEqual(
			expect.objectContaining({ action: 'recordingStateChanged', active: false }),
		);
		expect(await bg.send({ action: 'getRecordingStatus', tabId: bg.tabId })).toMatchObject({
			ok: false,
			active: false,
			sessionId: session.id,
			reason: 'stop_pending',
		});
		const stoppedBy = Date.now();
		put.mockRestore();
		// Recria o worker sem os mapas em memória, mantendo os dois storages.
		vi.resetModules();
		await import('../background');
		const { startDebugging } = await import('../debugLifecycle');
		await startDebugging(bg.tabId);
		expect((await sessionStore.get(session.id))?.endedAt).toBeLessThanOrEqual(stoppedBy);
		expect(bg.data).not.toHaveProperty(`pendingRecordingStop:${bg.tabId}`);
		expect(await sessionStore.findActiveByTab(bg.tabId)).toMatchObject({
			id: expect.not.stringMatching(session.id),
			endedAt: null,
		});
	});
});

test('falha de limpeza no IndexedDB mantém histórico e marcador no background', async () => {
	const { bootBackground, responsePaused } = await import('@/test/cdpHarness');
	const bg = await bootBackground({});
	await bg.paused(responsePaused());
	const before = await bg.send({ action: 'getSessionMarker' });
	const { indexedDBService } = await import('@/lib/indexedDB');
	vi.spyOn(indexedDBService, 'clearAllRequests').mockRejectedValueOnce(new Error('sem acesso'));
	expect(await bg.send({ action: 'clearAllRequests' })).toEqual({
		success: false,
		error: 'sem acesso',
	});
	expect(await bg.send({ action: 'getSessionMarker' })).toEqual(before);
	expect(await bg.send({ action: 'getAllRequests' })).toEqual({ allRequests: bg.history() });
	expect(await bg.send({ action: 'clearAllRequests' })).toEqual({ success: true });
	expect(await indexedDBService.getAllRequests()).toEqual({});
});
