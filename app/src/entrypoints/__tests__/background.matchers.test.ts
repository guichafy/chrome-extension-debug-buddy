import { describe, expect, test } from 'vitest';
import { bootBackground, makeRule, requestPaused, responsePaused } from '@/test/cdpHarness';
import type { Action, Matcher } from '@/types/rules';

const force500: Action = { type: 'responseModify', enabled: true, status: 500 };
const bodyMatcher: Matcher = { type: 'body', enabled: true, pattern: '"real"', isRegex: false };

describe('matchers avaliam o dado real do estágio', () => {
	test('header de resposta casa contra a resposta, não contra a request', async () => {
		const matcher: Matcher = {
			type: 'header',
			enabled: true,
			name: 'X-Env',
			value: 'prod',
			headerType: 'response',
		};
		const bg = await bootBackground({ rules: [makeRule('response', [force500], [matcher])] });
		await bg.paused(responsePaused({ responseHeaders: [{ name: 'x-env', value: 'prod' }] }));
		await bg.paused(
			responsePaused({
				requestId: 'r2',
				request: { url: 'https://api.test/x', method: 'GET', headers: { 'X-Env': 'prod' } },
			}),
		);
		expect(bg.releases().map((c) => c.method)).toEqual([
			'Fetch.fulfillRequest',
			'Fetch.continueRequest',
		]);
	});

	test('body de resposta decide se a regra casa', async () => {
		const bg = await bootBackground({ rules: [makeRule('response', [force500], [bodyMatcher])] });
		await bg.paused(responsePaused());
		bg.responders['Fetch.getResponseBody'] = () => ({ body: '{"b":1}', base64Encoded: false });
		await bg.paused(responsePaused({ requestId: 'r2' }));
		await bg.paused(responsePaused({ requestId: 'r3', responseStatusCode: 204 }));
		expect(bg.releases().map((c) => c.method)).toEqual([
			'Fetch.fulfillRequest',
			'Fetch.continueRequest',
			'Fetch.continueRequest',
		]);
		// Capturado uma única vez por resposta, mesmo servindo a matcher e histórico.
		expect(bg.commands.filter((c) => c.method === 'Fetch.getResponseBody')).toHaveLength(2);
	});

	test('request sem corpo não casa com matcher de body', async () => {
		const bg = await bootBackground({
			rules: [
				makeRule(
					'request',
					[{ type: 'block', enabled: true, errorReason: 'BlockedByClient' }],
					[bodyMatcher],
				),
			],
		});
		await bg.paused(requestPaused());
		expect(bg.releases()[0].method).toBe('Fetch.continueRequest');
	});
});
