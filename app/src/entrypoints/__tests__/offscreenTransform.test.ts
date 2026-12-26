import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('offscreenTransform — ciclo de vida do offscreen document', () => {
	let originalOffscreen: unknown;
	let originalGetContexts: unknown;
	let originalGetURL: unknown;
	let originalSendMessage: unknown;

	beforeEach(() => {
		vi.resetModules();
		vi.useFakeTimers();
		const c = chrome as unknown as {
			offscreen?: unknown;
			runtime: {
				getContexts?: unknown;
				getURL?: unknown;
				sendMessage?: unknown;
			};
		};
		originalOffscreen = c.offscreen;
		originalGetContexts = c.runtime.getContexts;
		originalGetURL = c.runtime.getURL;
		originalSendMessage = c.runtime.sendMessage;
		c.runtime.getURL = vi.fn((path: string) => `chrome-extension://test/${path}`);
	});

	afterEach(() => {
		vi.useRealTimers();
		const c = chrome as unknown as {
			offscreen?: unknown;
			runtime: {
				getContexts?: unknown;
				getURL?: unknown;
				sendMessage?: unknown;
			};
		};
		if (originalOffscreen === undefined) delete c.offscreen;
		else c.offscreen = originalOffscreen;
		if (originalGetContexts === undefined) delete c.runtime.getContexts;
		else c.runtime.getContexts = originalGetContexts;
		if (originalGetURL === undefined) delete c.runtime.getURL;
		else c.runtime.getURL = originalGetURL;
		c.runtime.sendMessage = originalSendMessage;
		vi.restoreAllMocks();
	});

	it('cria offscreen document com reason IFRAME_SCRIPTING e consulta runtime.getContexts quando disponível', async () => {
		let exists = false;
		const getContexts = vi.fn(async () =>
			exists ? [{ documentUrl: 'chrome-extension://test/offscreen.html' }] : [],
		);
		const createDocument = vi.fn(async () => {
			exists = true;
		});
		const closeDocument = vi.fn(async () => {
			exists = false;
		});
		const c = chrome as unknown as {
			offscreen: unknown;
			runtime: { getContexts: unknown };
		};
		c.runtime.getContexts = getContexts;
		c.offscreen = { createDocument, closeDocument };

		const { ensureOffscreenDocument, OFFSCREEN_DOCUMENT_PATH, OFFSCREEN_REASON } = await import(
			'../offscreenTransform'
		);
		await ensureOffscreenDocument();
		await ensureOffscreenDocument();

		expect(createDocument).toHaveBeenCalledTimes(1);
		expect(createDocument).toHaveBeenCalledWith({
			url: OFFSCREEN_DOCUMENT_PATH,
			reasons: [OFFSCREEN_REASON],
			justification: expect.stringContaining('sandbox.html'),
		});
		expect(OFFSCREEN_REASON).toBe('IFRAME_SCRIPTING');
		expect(getContexts).toHaveBeenCalledWith({
			contextTypes: ['OFFSCREEN_DOCUMENT'],
			documentUrls: ['chrome-extension://test/offscreen.html'],
		});
	});

	it('fecha o documento automaticamente após inatividade e cancela timer quando chega novo transform', async () => {
		let exists = false;
		const createDocument = vi.fn(async () => {
			exists = true;
		});
		const closeDocument = vi.fn(async () => {
			exists = false;
		});
		const c = chrome as unknown as {
			offscreen: unknown;
			runtime: { getContexts?: unknown; sendMessage: unknown };
		};
		delete c.runtime.getContexts;
		c.offscreen = {
			hasDocument: vi.fn(async () => exists),
			createDocument,
			closeDocument,
		};
		c.runtime.sendMessage = vi.fn(async () => ({ ok: true, output: { ok: 1 } }));

		const { runAdvancedTransformInOffscreen, OFFSCREEN_IDLE_TIMEOUT_MS } = await import(
			'../offscreenTransform'
		);

		const first = await runAdvancedTransformInOffscreen('return response;', { a: 1 });
		expect(first).toEqual({ ok: true, output: { ok: 1 } });
		expect(closeDocument).not.toHaveBeenCalled();

		// Nova execução antes de expirar o idle timeout reinicia a contagem.
		await vi.advanceTimersByTimeAsync(OFFSCREEN_IDLE_TIMEOUT_MS - 5000);
		expect(closeDocument).not.toHaveBeenCalled();

		await runAdvancedTransformInOffscreen('return response;', { a: 2 });
		await vi.advanceTimersByTimeAsync(OFFSCREEN_IDLE_TIMEOUT_MS - 5000);
		expect(closeDocument).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(5000);
		expect(closeDocument).toHaveBeenCalledTimes(1);
		expect(exists).toBe(false);
	});

	it('não fecha enquanto há transform em voo sem force, mas fecha imediatamente com force=true', async () => {
		let exists = false;
		let resolveSend!: (v: unknown) => void;
		const c = chrome as unknown as {
			offscreen: unknown;
			runtime: { getContexts?: unknown; sendMessage: unknown };
		};
		delete c.runtime.getContexts;
		const closeDocument = vi.fn(async () => {
			exists = false;
		});
		c.offscreen = {
			hasDocument: vi.fn(async () => exists),
			createDocument: vi.fn(async () => {
				exists = true;
			}),
			closeDocument,
		};
		c.runtime.sendMessage = vi.fn(
			() =>
				new Promise((resolve) => {
					resolveSend = resolve;
				}),
		);

		const { runAdvancedTransformInOffscreen, closeOffscreenDocument } = await import(
			'../offscreenTransform'
		);

		const inFlight = runAdvancedTransformInOffscreen('return response;', {});
		await vi.advanceTimersByTimeAsync(0);
		expect(exists).toBe(true);

		expect(await closeOffscreenDocument()).toBe(false);
		expect(closeDocument).not.toHaveBeenCalled();

		expect(await closeOffscreenDocument({ force: true })).toBe(true);
		expect(closeDocument).toHaveBeenCalledTimes(1);
		expect(exists).toBe(false);

		resolveSend({ ok: true, output: {} });
		await inFlight;
	});

	it('serializa close em andamento antes de uma nova criação', async () => {
		let exists = true;
		const order: string[] = [];
		let finishClose!: () => void;
		const c = chrome as unknown as {
			offscreen: unknown;
			runtime: { getContexts?: unknown };
		};
		delete c.runtime.getContexts;
		c.offscreen = {
			hasDocument: vi.fn(async () => exists),
			closeDocument: vi.fn(
				() =>
					new Promise<void>((resolve) => {
						order.push('close:start');
						finishClose = () => {
							exists = false;
							order.push('close:end');
							resolve();
						};
					}),
			),
			createDocument: vi.fn(async () => {
				order.push('create');
				exists = true;
			}),
		};

		const { closeOffscreenDocument, ensureOffscreenDocument } = await import(
			'../offscreenTransform'
		);

		const closing = closeOffscreenDocument();
		await Promise.resolve();
		await Promise.resolve();
		const ensuring = ensureOffscreenDocument();
		await Promise.resolve();
		expect(order).toEqual(['close:start']);

		finishClose();
		await Promise.all([closing, ensuring]);
		expect(order).toEqual(['close:start', 'close:end', 'create']);
	});

	it('lança erro explícito quando não existe API para verificar o offscreen document', async () => {
		const c = chrome as unknown as {
			offscreen: unknown;
			runtime: { getContexts?: unknown };
		};
		delete c.runtime.getContexts;
		c.offscreen = {
			createDocument: vi.fn(async () => undefined),
		};

		const { ensureOffscreenDocument } = await import('../offscreenTransform');
		await expect(ensureOffscreenDocument()).rejects.toThrow(
			'Nem chrome.runtime.getContexts nem chrome.offscreen.hasDocument estão disponíveis',
		);
	});
});
