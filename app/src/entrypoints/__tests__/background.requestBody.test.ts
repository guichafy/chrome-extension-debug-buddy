import { describe, expect, test } from 'vitest';
import { bootBackground, fromBase64, makeRule, requestPaused } from '@/test/cdpHarness';

const post = (postData: string) =>
	requestPaused({
		request: { url: 'https://api.test/x', method: 'POST', headers: {}, postData },
	});

// `Fetch.continueRequest.postData` é um campo binário do CDP (base64): texto puro
// é rejeitado ou chega adulterado ao servidor.
describe('corpo de request modificado', () => {
	test('requestModify envia o corpo em base64 UTF-8 e registra o texto', async () => {
		const bg = await bootBackground({
			rules: [
				makeRule('request', [{ type: 'requestModify', enabled: true, body: '{"nome":"João"}' }]),
			],
		});
		await bg.paused(post('{"nome":"Ana"}'));
		const [{ method, params }] = bg.releases();
		expect(method).toBe('Fetch.continueRequest');
		expect(fromBase64(params.postData)).toBe('{"nome":"João"}');
	});

	test('edição no breakpoint envia o corpo em base64', async () => {
		const bg = await bootBackground({
			rules: [makeRule('request', [{ type: 'breakpoint', enabled: true }])],
		});
		await bg.paused(post('{"n":1}'));
		await bg.send({
			action: 'approveInterceptionWithEdit',
			requestId: 'r1',
			interceptionEdit: { postData: '{"n":"ç"}' },
		});
		expect(fromBase64(bg.releases()[0].params.postData)).toBe('{"n":"ç"}');
	});

	test('corpo inalterado não é reenviado', async () => {
		const bg = await bootBackground({
			rules: [
				makeRule('request', [{ type: 'requestModify', enabled: true, addHeaders: { 'X-A': '1' } }]),
			],
		});
		await bg.paused(post('{"n":1}'));
		expect(bg.releases()[0].params).not.toHaveProperty('postData');
	});
});
