import { describe, expect, test } from 'vitest';
import {
	bootBackground,
	fromBase64,
	makeRule,
	requestPaused,
	responsePaused,
} from '@/test/cdpHarness';
import type { Action } from '@/types/rules';

const setStatus: Action = { type: 'responseModify', enabled: true, status: 500 };
const setBody: Action = { type: 'responseModify', enabled: true, body: '{"forced":"ação"}' };
const addHeader: Action = { type: 'responseModify', enabled: true, addHeaders: { 'X-Two': '2' } };
const breakpoint: Action = { type: 'breakpoint', enabled: true, description: '' };
const transform: Action = {
	type: 'transform',
	enabled: true,
	mode: 'declarative',
	operations: [{ id: 'o', type: 'add', path: '$.extra', value: '1' }],
};

describe('cadeia de regras no Response stage', () => {
	test('responseModify altera a resposta entregue e o histórico guarda original + diff', async () => {
		const bg = await bootBackground({ rules: [makeRule('response', [setStatus, setBody])] });
		await bg.paused(responsePaused());
		const [release] = bg.releases();
		expect(release.method).toBe('Fetch.fulfillRequest');
		expect(release.params.responseCode).toBe(500);
		expect(fromBase64(release.params.body)).toBe('{"forced":"ação"}');
		expect(bg.history().r1).toMatchObject({
			status: 200,
			body: '{"real":1}',
			appliedTypes: ['responseModify'],
			responseModified: {
				status: 500,
				statusPhrase: 'Internal Server Error',
				body: '{"forced":"ação"}',
			},
		});
	});

	test('todas as regras que casam rodam, em ordem, com uma única resposta', async () => {
		const bg = await bootBackground({
			rules: [makeRule('response', [setStatus]), makeRule('response', [transform, addHeader])],
		});
		await bg.paused(responsePaused());
		expect(bg.releases()).toHaveLength(1);
		const [{ params }] = bg.releases();
		expect(params.responseCode).toBe(500);
		expect(JSON.parse(fromBase64(params.body))).toEqual({ real: 1, extra: 1 });
		expect(params.responseHeaders).toContainEqual({ name: 'X-Two', value: '2' });
		expect(bg.history().r1).toMatchObject({
			appliedTypes: ['responseModify', 'transform'],
			isTransformed: true,
			body: '{"real":1}',
		});
	});

	test('mudar só headers preserva o corpo e os Set-Cookie repetidos', async () => {
		const bg = await bootBackground({ rules: [makeRule('response', [addHeader])] });
		const responseHeaders = [
			{ name: 'Set-Cookie', value: 'a=1' },
			{ name: 'Set-Cookie', value: 'b=2' },
			{ name: 'Content-Type', value: 'application/json' },
		];
		await bg.paused(responsePaused({ responseHeaders }));
		const [{ params }] = bg.releases();
		expect(params).not.toHaveProperty('body');
		expect(params.responseHeaders).toEqual([...responseHeaders, { name: 'X-Two', value: '2' }]);
	});

	test('headers e status funcionam em resposta sem corpo capturável', async () => {
		const bg = await bootBackground({ rules: [makeRule('response', [addHeader])] });
		await bg.paused(responsePaused({ responseStatusCode: 204, responseStatusText: 'No Content' }));
		expect(bg.releases()[0]).toMatchObject({ method: 'Fetch.fulfillRequest' });
		expect(bg.history().r1.captureError).toBeUndefined();
	});

	test('aprovar um breakpoint mantém o que as ações anteriores modificaram', async () => {
		const bg = await bootBackground({
			rules: [makeRule('response', [setStatus, setBody, breakpoint])],
		});
		await bg.paused(responsePaused());
		const { pendingInterceptions } = await bg.send<{
			pendingInterceptions: Record<string, Record<string, unknown>>;
		}>({ action: 'getPendingInterceptions' });
		expect(pendingInterceptions.r1).toMatchObject({ response: { status: 500 } });
		expect(pendingInterceptions.r1).not.toHaveProperty('original');
		expect(bg.releases()).toHaveLength(0);

		await bg.send({ action: 'approveInterception', requestId: 'r1' });
		expect(bg.releases()).toHaveLength(1);
		expect(bg.releases()[0]).toMatchObject({
			method: 'Fetch.fulfillRequest',
			params: { responseCode: 500 },
		});
		expect(bg.history().r1).toMatchObject({ isWaiting: false, responseModified: { status: 500 } });
	});

	test('encerrar a análise também entrega a resposta modificada', async () => {
		const bg = await bootBackground({ rules: [makeRule('response', [setStatus, breakpoint])] });
		await bg.paused(responsePaused());
		await bg.background._testStopDebugging();
		expect(bg.releases()).toEqual([
			{
				method: 'Fetch.fulfillRequest',
				params: expect.objectContaining({ responseCode: 500 }),
			},
		]);
	});

	test('breakpoint sem modificação libera com continueRequest', async () => {
		const bg = await bootBackground({ rules: [makeRule('response', [breakpoint])] });
		await bg.paused(responsePaused());
		expect(bg.history().r1).toMatchObject({ isWaiting: true, appliedTypes: ['breakpoint'] });
		await bg.send({ action: 'approveInterception', requestId: 'r1' });
		expect(bg.releases()).toEqual([
			{ method: 'Fetch.continueRequest', params: { requestId: 'r1' } },
		]);
	});

	test('falha de uma ação aborta a request e diz qual regra falhou', async () => {
		const bg = await bootBackground({ rules: [makeRule('response', [setStatus, transform])] });
		bg.responders['Fetch.getResponseBody'] = () => ({ body: 'não é json', base64Encoded: false });
		await bg.paused(responsePaused());
		expect(bg.releases()).toEqual([
			{ method: 'Fetch.failRequest', params: { requestId: 'r1', errorReason: 'Failed' } },
		]);
		const record = bg.history().r1;
		expect(record.captureError).toMatch(/^Transform falhou: Body não é JSON válido/);
		expect(record.appliedTypes).toEqual(['responseModify', 'transform']);
	});

	test('efeitos do Request stage chegam ao registro final', async () => {
		const bg = await bootBackground({
			rules: [
				makeRule('request', [
					{ type: 'requestDelay', enabled: true, timeMs: 1 },
					{ type: 'requestModify', enabled: true, setHeaders: { 'X-A': '1' } },
				]),
				makeRule('response', [setStatus]),
			],
		});
		await bg.paused(requestPaused());
		await bg.paused(responsePaused());
		expect(bg.history().r1).toMatchObject({
			appliedTypes: ['latency', 'requestModify', 'responseModify'],
			delayMs: 1,
			requestModified: { headers: { 'X-A': '1' } },
		});
	});

	test('valores sensíveis escritos por uma regra são redigidos no histórico', async () => {
		const bg = await bootBackground({
			rules: [
				makeRule('response', [
					{ type: 'responseModify', enabled: true, setHeaders: { 'Set-Cookie': 'sid=segredo' } },
				]),
			],
		});
		await bg.paused(responsePaused());
		expect(bg.releases()[0].params.responseHeaders).toContainEqual({
			name: 'Set-Cookie',
			value: 'sid=segredo',
		});
		expect(JSON.stringify(bg.history().r1)).not.toContain('segredo');
	});
});
