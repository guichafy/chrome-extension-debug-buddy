import { describe, expect, test } from 'vitest';
import {
	type BackgroundHarness,
	bootBackground,
	fromBase64,
	makeRule,
	requestPaused,
} from '@/test/cdpHarness';

const chain = () =>
	makeRule('request', [
		{
			type: 'requestModify',
			enabled: true,
			method: 'PUT',
			setHeaders: { 'X-Injected': '1' },
			body: '{"n":2}',
		},
		{ type: 'breakpoint', enabled: true },
	]);

const paused = () =>
	requestPaused({
		request: {
			url: 'https://api.test/x',
			method: 'POST',
			headers: { Accept: '*/*' },
			postData: '{"n":1}',
		},
	});

function expectModifiedRelease(bg: BackgroundHarness) {
	expect(bg.releases()).toHaveLength(1);
	const [{ method, params }] = bg.releases();
	expect(method).toBe('Fetch.continueRequest');
	expect(params).toMatchObject({
		method: 'PUT',
		headers: [
			{ name: 'Accept', value: '*/*' },
			{ name: 'X-Injected', value: '1' },
		],
	});
	expect(fromBase64(params.postData)).toBe('{"n":2}');
}

describe('requestModify seguido de breakpoint', () => {
	test('aprovar sem editar envia a request modificada', async () => {
		const bg = await bootBackground({ rules: [chain()] });
		await bg.paused(paused());
		await bg.send({ action: 'approveInterception', requestId: 'r1' });
		expectModifiedRelease(bg);
	});

	test('editar um campo mantém as demais modificações da regra', async () => {
		const bg = await bootBackground({ rules: [chain()] });
		await bg.paused(paused());
		await bg.send({
			action: 'approveInterceptionWithEdit',
			requestId: 'r1',
			interceptionEdit: { url: 'https://api.test/y' },
		});
		expectModifiedRelease(bg);
		expect(bg.releases()[0].params.url).toBe('https://api.test/y');
	});

	test('encerrar a análise envia a request modificada', async () => {
		const bg = await bootBackground({ rules: [chain()] });
		await bg.paused(paused());
		await bg.background._testStopDebugging();
		expectModifiedRelease(bg);
	});

	test('desabilitar a regra libera a request já modificada', async () => {
		const rule = chain();
		const bg = await bootBackground({ rules: [rule] });
		await bg.paused(paused());
		await bg.changeRules([{ ...rule, enabled: false }]);
		expectModifiedRelease(bg);
	});

	test('desfazer a modificação na edição envia a request original', async () => {
		const bg = await bootBackground({ rules: [chain()] });
		await bg.paused(paused());
		await bg.send({
			action: 'approveInterceptionWithEdit',
			requestId: 'r1',
			interceptionEdit: { method: 'POST', headers: { Accept: '*/*' }, postData: '{"n":1}' },
		});
		expect(bg.releases()).toEqual([
			{ method: 'Fetch.continueRequest', params: { requestId: 'r1' } },
		]);
	});
});
