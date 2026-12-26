import { expect, test, vi } from 'vitest';
import { bootBackground, fromBase64, makeRule, responsePaused, settle } from '@/test/cdpHarness';

test('rajada inicial de scripts avançados espera o offscreen terminar de carregar', async () => {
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

	// Como no Chrome: `hasDocument()` responde true assim que a criação começa,
	// mas o listener só existe quando a página termina de carregar.
	let exists = false;
	let listening = false;
	const createDocument = vi.fn(async () => {
		if (exists) throw new Error('Only a single offscreen document may be created.');
		exists = true;
		await settle(20);
		listening = true;
	});
	const c = chrome as any;
	c.offscreen = { hasDocument: vi.fn(async () => exists), createDocument };
	c.runtime.sendMessage = vi.fn(async (message: { target?: string }) => {
		if (message.target !== 'offscreen') return {};
		return listening ? { ok: true, output: { feito: true } } : undefined;
	});

	const first = bg.paused(responsePaused({ requestId: 'a' }));
	await settle(5);
	const others = ['b', 'c'].map((requestId) => bg.paused(responsePaused({ requestId })));
	await Promise.all([first, ...others]);
	await settle(40);

	expect(createDocument).toHaveBeenCalledTimes(1);
	const releases = bg.releases();
	expect(releases.map((r) => r.method)).toEqual(Array(3).fill('Fetch.fulfillRequest'));
	for (const { params } of releases) {
		expect(JSON.parse(fromBase64(params.body))).toEqual({ feito: true });
	}
	delete c.offscreen;
});
