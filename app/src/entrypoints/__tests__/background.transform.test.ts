import { describe, expect, test } from 'vitest';
import { base64, bootBackground, fromBase64, makeRule, responsePaused } from '@/test/cdpHarness';
import { createTemplateRule } from '@/domain/ruleTemplates';
import type { TransformAction } from '@/types/rules';

const transform = (extra: Partial<TransformAction>): TransformAction => ({
	type: 'transform',
	enabled: true,
	mode: 'declarative',
	...extra,
});

const html = {
	responseHeaders: [
		{ name: 'Content-Type', value: 'text/html; charset=utf-8' },
		{ name: 'X-Powered-By', value: 'demo' },
	],
};

describe('Transform no Response stage', () => {
	test('aplica status e headers sem exigir corpo JSON', async () => {
		const bg = await bootBackground({
			rules: [
				makeRule('response', [
					transform({
						status: 418,
						addHeaders: { 'X-Debug': '1' },
						removeHeaders: ['x-powered-by'],
					}),
				]),
			],
		});
		bg.responders['Fetch.getResponseBody'] = () => ({
			body: base64('<h1>olá</h1>'),
			base64Encoded: true,
		});
		await bg.paused(responsePaused(html));
		const [{ method, params }] = bg.releases();
		expect(method).toBe('Fetch.fulfillRequest');
		expect(params.responseCode).toBe(418);
		expect(params).not.toHaveProperty('body');
		expect(params.responseHeaders).toEqual([
			{ name: 'Content-Type', value: 'text/html; charset=utf-8' },
			{ name: 'X-Debug', value: '1' },
		]);
	});

	test('o template de CORS entrega o header, inclusive em resposta 204', async () => {
		const template = createTemplateRule('transform_cors_header');
		const bg = await bootBackground({ rules: [makeRule('response', template.actions)] });
		await bg.paused(
			responsePaused({
				responseStatusCode: 204,
				responseStatusText: 'No Content',
				responseHeaders: [],
			}),
		);
		const [{ params }] = bg.releases();
		expect(params.responseHeaders).toEqual([{ name: 'access-control-allow-origin', value: '*' }]);
		expect(bg.history().r1.captureError).toBeUndefined();
	});

	test('replaceBody substitui o corpo e as operações atuam sobre ele', async () => {
		const bg = await bootBackground({
			rules: [
				makeRule('response', [
					transform({
						replaceBody: '{"novo":true}',
						operations: [{ id: 'o', type: 'add', path: '$.extra', value: '1' }],
					}),
				]),
			],
		});
		await bg.paused(responsePaused());
		expect(JSON.parse(fromBase64(bg.releases()[0].params.body))).toEqual({
			novo: true,
			extra: 1,
		});
	});

	test('JSON com BOM é transformado', async () => {
		const bg = await bootBackground({
			rules: [
				makeRule('response', [
					transform({ operations: [{ id: 'o', type: 'add', path: '$.extra', value: '1' }] }),
				]),
			],
		});
		bg.responders['Fetch.getResponseBody'] = () => ({
			body: base64('\uFEFF{"real":1}'),
			base64Encoded: true,
		});
		await bg.paused(responsePaused());
		expect(JSON.parse(fromBase64(bg.releases()[0].params.body))).toEqual({ real: 1, extra: 1 });
	});

	test('operações sobre corpo que não é JSON continuam falhando de forma explícita', async () => {
		const bg = await bootBackground({
			rules: [
				makeRule('response', [
					transform({ operations: [{ id: 'o', type: 'add', path: '$.extra', value: '1' }] }),
				]),
			],
		});
		bg.responders['Fetch.getResponseBody'] = () => ({
			body: base64('<h1>x</h1>'),
			base64Encoded: true,
		});
		await bg.paused(responsePaused(html));
		expect(bg.releases()[0].method).toBe('Fetch.failRequest');
		expect(bg.history().r1.captureError).toContain('JSON');
	});
});
