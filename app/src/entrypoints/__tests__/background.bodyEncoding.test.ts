import { afterEach, describe, expect, test, vi } from 'vitest';
import { base64, bootBackground, fromBase64, makeRule, responsePaused } from '@/test/cdpHarness';

const breakpointRule = () =>
	makeRule('response', [{ type: 'breakpoint', enabled: true, description: '' }]);

describe('codificação do corpo da resposta', () => {
	afterEach(() => vi.restoreAllMocks());

	test('captura UTF-8 sem corromper acentos', async () => {
		const bg = await bootBackground({});
		bg.responders['Fetch.getResponseBody'] = () => ({
			body: base64('{"cidade":"São Paulo ☕"}'),
			base64Encoded: true,
		});
		await bg.paused(responsePaused());
		expect(bg.history().r1.response?.body).toBe('{"cidade":"São Paulo ☕"}');
		expect(bg.history().r1.bodyEncoding).toBe('text');
	});

	test('preserva binário byte a byte e o marca como binário', async () => {
		const bg = await bootBackground({});
		const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00]);
		bg.responders['Fetch.getResponseBody'] = () => ({ body: base64(bytes), base64Encoded: true });
		await bg.paused(
			responsePaused({ responseHeaders: [{ name: 'Content-Type', value: 'image/png' }] }),
		);
		const saved = bg.history().r1;
		expect([...(saved.body as string)].map((ch) => ch.charCodeAt(0))).toEqual([...bytes]);
		expect(saved.bodyEncoding).toBe('binary');
	});

	test('editar só o status de uma resposta pausada não reenvia o corpo', async () => {
		const bg = await bootBackground({ rules: [breakpointRule()] });
		const bytes = Uint8Array.from([0x89, 0x50, 0xff]);
		bg.responders['Fetch.getResponseBody'] = () => ({ body: base64(bytes), base64Encoded: true });
		const headers = { 'Content-Type': 'image/png' };
		await bg.paused(
			responsePaused({ responseHeaders: [{ name: 'Content-Type', value: 'image/png' }] }),
		);
		const { pendingInterceptions } = await bg.send<{
			pendingInterceptions: Record<string, { response: { body: string } }>;
		}>({ action: 'getPendingInterceptions' });
		const result = await bg.send({
			action: 'approveInterceptionWithEdit',
			requestId: 'r1',
			interceptionEdit: { status: 500, headers, body: pendingInterceptions.r1.response.body },
		});
		expect(result.success).toBe(true);
		const [release] = bg.releases();
		expect(release.method).toBe('Fetch.fulfillRequest');
		expect(release.params.responseCode).toBe(500);
		expect(release.params).not.toHaveProperty('body');
	});

	test('corpo editado em charset legado sai em UTF-8 com o charset corrigido', async () => {
		const bg = await bootBackground({ rules: [breakpointRule()] });
		const type = 'text/plain; charset=iso-8859-1';
		bg.responders['Fetch.getResponseBody'] = () => ({
			body: base64(Uint8Array.from([0x53, 0xe3, 0x6f])),
			base64Encoded: true,
		});
		await bg.paused(responsePaused({ responseHeaders: [{ name: 'Content-Type', value: type }] }));
		expect(bg.history().r1.body).toBe('São');
		await bg.send({
			action: 'approveInterceptionWithEdit',
			requestId: 'r1',
			interceptionEdit: { status: 200, headers: { 'Content-Type': type }, body: 'São João' },
		});
		const [release] = bg.releases();
		expect(fromBase64(release.params.body)).toBe('São João');
		expect(release.params.responseHeaders).toEqual([
			{ name: 'Content-Type', value: 'text/plain; charset=utf-8' },
		]);
	});
});
