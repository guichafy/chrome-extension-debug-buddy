import { describe, expect, test } from 'vitest';
import { bootBackground, responsePaused } from '@/test/cdpHarness';

const selectTab = (tabId: number) => ({
	action: 'setTargetTab',
	tabId,
	tabTitle: `tab ${tabId}`,
	tabUrl: `https://tab${tabId}.test/`,
});

describe('troca da aba alvo', () => {
	test('é recusada com a análise ativa em outra aba e aceita depois de parar', async () => {
		const bg = await bootBackground({ tabId: 7 });
		expect(await bg.send(selectTab(9))).toMatchObject({
			success: false,
			errorCode: 'analysis_active',
		});
		expect(bg.broadcasts.some((m) => m.action === 'targetTabSelected')).toBe(false);

		await bg.background._testStopDebugging();
		expect(await bg.send(selectTab(9))).toEqual({ success: true });
	});

	test('escolher de novo a aba já analisada é aceito', async () => {
		const bg = await bootBackground({ tabId: 7 });
		expect(await bg.send(selectTab(7))).toEqual({ success: true });
	});

	test('os insights são contabilizados na aba anexada', async () => {
		const bg = await bootBackground({ tabId: 7 });
		await bg.paused(
			responsePaused({
				responseHeaders: [
					{ name: 'Content-Type', value: 'application/json' },
					{ name: 'X-Powered-By', value: 'Express' },
				],
			}),
		);
		const reply = await bg.send<{ ok: boolean; snapshot: unknown }>({
			action: 'getLiveSnapshot',
			tabId: 7,
		});
		expect(JSON.stringify(reply)).toMatch(/express/i);
	});
});
