import { describe, expect, test } from 'vitest';
import { bootBackground, makeRule, requestPaused } from '@/test/cdpHarness';

// Quando a rede falha, o CDP pausa no Response stage com `responseErrorReason` e
// SEM `responseStatusCode`.
const failed = () => requestPaused({ responseErrorReason: 'ConnectionRefused' });

describe('falha de rede', () => {
	test('é registrada com o motivo, liberada e enviada ao replay', async () => {
		const bg = await bootBackground({});
		await bg.paused(requestPaused());
		await bg.paused(failed());
		expect(bg.releases().map((c) => c.method)).toEqual([
			'Fetch.continueRequest',
			'Fetch.continueRequest',
		]);
		expect(bg.history().r1).toMatchObject({
			status: 0,
			statusText: 'ConnectionRefused',
			captureError: 'Falha de rede (ConnectionRefused).',
			appliedTypes: ['proxy'],
		});
		const events = (await bg.session())?.events.filter((e) => e.type === 'network');
		expect(events).toHaveLength(1);
	});

	test('não reexecuta regras de request e mantém o que elas aplicaram', async () => {
		const bg = await bootBackground({
			rules: [
				makeRule('request', [
					{ type: 'requestModify', enabled: true, setHeaders: { 'X-A': '1' } },
					{ type: 'breakpoint', enabled: true },
				]),
			],
		});
		await bg.paused(requestPaused());
		await bg.send({ action: 'approveInterception', requestId: 'r1' });
		await bg.paused(failed());
		expect(bg.releases()).toHaveLength(2);
		expect(bg.releases()[1].params).toEqual({ requestId: 'r1' });
		const { pendingInterceptions } = await bg.send({ action: 'getPendingInterceptions' });
		expect(pendingInterceptions).toEqual({});
		expect(bg.history().r1.isWaiting).toBeUndefined();
		expect(bg.history().r1).toMatchObject({
			appliedTypes: ['requestModify', 'breakpoint'],
			requestModified: { headers: { 'X-A': '1' } },
		});
	});
});
