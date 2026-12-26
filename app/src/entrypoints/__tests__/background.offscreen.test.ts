import { afterEach, describe, expect, test, vi } from 'vitest';
import { bootBackground, fromBase64, makeRule, responsePaused, settle } from '@/test/cdpHarness';
import { OFFSCREEN_REASON } from '@/entrypoints/offscreenTransform';

function installMockOffscreen(options?: { createDelayMs?: number }) {
	let exists = false;
	let listening = false;
	const createDocument = vi.fn(async () => {
		if (exists) throw new Error('Only a single offscreen document may be created.');
		exists = true;
		if (options?.createDelayMs) await settle(options.createDelayMs);
		listening = true;
	});
	const closeDocument = vi.fn(async () => {
		if (!exists) throw new Error('No current offscreen document.');
		exists = false;
		listening = false;
	});
	const c = chrome as any;
	c.offscreen = {
		hasDocument: vi.fn(async () => exists),
		createDocument,
		closeDocument,
	};
	c.runtime.sendMessage = vi.fn(async (message: { target?: string }) => {
		if (message.target !== 'offscreen') return {};
		return listening ? { ok: true, output: { feito: true } } : undefined;
	});
	return {
		createDocument,
		closeDocument,
		exists: () => exists,
	};
}

afterEach(() => {
	delete (chrome as any).offscreen;
});

describe('offscreen no background — criação IFRAME_SCRIPTING e closeDocument', () => {
	test('rajada inicial de scripts avançados usa IFRAME_SCRIPTING e espera o offscreen carregar', async () => {
		const bg = await bootBackground({
			rules: [
				makeRule('response', [
					{
						type: 'transform',
						enabled: true,
						mode: 'advanced',
						advancedScript: 'return { feito: true };',
					},
				]),
			],
		});

		const offscreen = installMockOffscreen({ createDelayMs: 20 });

		const first = bg.paused(responsePaused({ requestId: 'a' }));
		await settle(5);
		const others = ['b', 'c'].map((requestId) => bg.paused(responsePaused({ requestId })));
		await Promise.all([first, ...others]);
		await settle(40);

		expect(offscreen.createDocument).toHaveBeenCalledTimes(1);
		expect(offscreen.createDocument).toHaveBeenCalledWith(
			expect.objectContaining({
				url: 'offscreen.html',
				reasons: [OFFSCREEN_REASON],
			}),
		);
		expect(OFFSCREEN_REASON).toBe('IFRAME_SCRIPTING');
		const releases = bg.releases();
		expect(releases.map((r) => r.method)).toEqual(Array(3).fill('Fetch.fulfillRequest'));
		for (const { params } of releases) {
			expect(JSON.parse(fromBase64(params.body))).toEqual({ feito: true });
		}
	});

	test('stopDebugging fecha o offscreen document via chrome.offscreen.closeDocument()', async () => {
		const bg = await bootBackground({
			rules: [
				makeRule('response', [
					{
						type: 'transform',
						enabled: true,
						mode: 'advanced',
						advancedScript: 'return { feito: true };',
					},
				]),
			],
		});
		const offscreen = installMockOffscreen();

		await bg.paused(responsePaused({ requestId: 'r-stop' }));
		expect(offscreen.exists()).toBe(true);

		await bg.stopDebugging();
		expect(offscreen.closeDocument).toHaveBeenCalledTimes(1);
		expect(offscreen.exists()).toBe(false);
	});

	test('detach externo do debugger também fecha o offscreen document', async () => {
		const bg = await bootBackground({
			rules: [
				makeRule('response', [
					{
						type: 'transform',
						enabled: true,
						mode: 'advanced',
						advancedScript: 'return { feito: true };',
					},
				]),
			],
		});
		const offscreen = installMockOffscreen();

		await bg.paused(responsePaused({ requestId: 'r-detach' }));
		expect(offscreen.exists()).toBe(true);

		for (const listener of bg.onDetach.listeners) {
			listener({ tabId: bg.tabId }, 'canceled_by_user');
		}
		await settle(30);
		expect(offscreen.closeDocument).toHaveBeenCalledTimes(1);
		expect(offscreen.exists()).toBe(false);
	});

	test('desabilitar a última regra de transform avançado fecha o offscreen document', async () => {
		const rule = makeRule('response', [
			{
				type: 'transform',
				enabled: true,
				mode: 'advanced',
				advancedScript: 'return { feito: true };',
			},
		]);
		const bg = await bootBackground({ rules: [rule] });
		const offscreen = installMockOffscreen();

		await bg.paused(responsePaused({ requestId: 'r-rules' }));
		expect(offscreen.exists()).toBe(true);

		await bg.changeRules([{ ...rule, enabled: false }]);
		expect(offscreen.closeDocument).toHaveBeenCalledTimes(1);
		expect(offscreen.exists()).toBe(false);
	});
});
