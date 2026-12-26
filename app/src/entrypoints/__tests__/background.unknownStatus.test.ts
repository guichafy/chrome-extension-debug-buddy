import { describe, expect, test } from 'vitest';
import { bootBackground, makeRule, requestPaused, responsePaused } from '@/test/cdpHarness';

// O Chromium recusa `Fetch.fulfillRequest` com frase ausente/vazia quando o
// status não está na tabela dele ("Invalid http status code or phrase"), mas
// aceita um espaço — e a página recebe `statusText === ""`, como em HTTP/2.
describe('status sem frase conhecida', () => {
	test('resposta HTTP/2 520 passa e é registrada sem frase inventada', async () => {
		const bg = await bootBackground({});
		await bg.paused(responsePaused({ responseStatusCode: 520, responseStatusText: '' }));
		expect(bg.releases().map((c) => c.method)).toEqual(['Fetch.continueRequest']);
		expect(bg.history().r1).toMatchObject({ status: 520, statusText: '' });
	});

	test('mock com status fora da tabela é entregue nos dois estágios', async () => {
		const mock = { type: 'mock', enabled: true, status: 419, headers: {}, body: 'x' } as const;
		for (const stage of ['request', 'response'] as const) {
			const bg = await bootBackground({ rules: [makeRule(stage, [mock])] });
			await bg.paused(stage === 'request' ? requestPaused() : responsePaused());
			expect(bg.releases()).toEqual([
				{
					method: 'Fetch.fulfillRequest',
					params: expect.objectContaining({ responseCode: 419, responsePhrase: ' ' }),
				},
			]);
			expect(bg.history().r1).toMatchObject({ status: 419, statusText: '' });
			expect(bg.history().r1.captureError).toBeUndefined();
		}
	});

	test('edição para status fora da tabela é aceita', async () => {
		const bg = await bootBackground({
			rules: [makeRule('response', [{ type: 'breakpoint', enabled: true, description: '' }])],
		});
		await bg.paused(responsePaused());
		// A pendência só é publicada após o IndexedDB concluir a gravação.
		await vi.waitFor(() => {
			expect(bg.broadcasts).toContainEqual(
				expect.objectContaining({ action: 'newPendingInterception', requestId: 'r1' }),
			);
		});
		const result = await bg.send({
			action: 'approveInterceptionWithEdit',
			requestId: 'r1',
			interceptionEdit: { status: 599, headers: {}, body: '{}' },
		});
		expect(result).toMatchObject({ success: true });
		expect(bg.releases()[0].params).toMatchObject({ responseCode: 599, responsePhrase: ' ' });
	});
});
