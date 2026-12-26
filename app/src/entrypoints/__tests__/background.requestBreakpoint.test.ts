import { describe, expect, test } from 'vitest';
import {
	type BackgroundHarness,
	bootBackground,
	fromBase64,
	makeRule,
	requestPaused,
	responsePaused,
	settle,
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

describe('registro da request pausada antes do envio', () => {
	const pauseRule = () => makeRule('request', [{ type: 'breakpoint', enabled: true }]);

	const networkEvents = async (bg: BackgroundHarness) =>
		((await bg.session())?.events ?? []).filter((event) => event.type === 'network');

	test('aparece no histórico como pendente, sem status, antes da pendência', async () => {
		const bg = await bootBackground({ rules: [chain()] });
		await bg.paused(paused());

		expect(bg.history().r1).toMatchObject({
			method: 'POST',
			status: 0,
			isWaiting: true,
			appliedTypes: ['requestModify', 'breakpoint'],
			request: { postData: '{"n":1}' },
			requestModified: { method: 'PUT', postData: '{"n":2}' },
		});
		const order = bg.broadcasts.map((message) => message.action);
		expect(order.indexOf('newRequest')).toBeLessThan(order.indexOf('newPendingInterception'));
	});

	test('a redação do registro não altera o que é enviado ao servidor', async () => {
		const bg = await bootBackground({ rules: [chain()] });
		await bg.paused(
			requestPaused({
				request: {
					url: 'https://api.test/x',
					method: 'POST',
					headers: { Authorization: 'Bearer segredo' },
					postData: '{"n":1}',
				},
			}),
		);
		expect(bg.history().r1.request?.headers).toEqual({ Authorization: '[REDACTED]' });

		await bg.send({ action: 'approveInterception', requestId: 'r1' });
		expect(bg.releases()[0].params.headers).toContainEqual({
			name: 'Authorization',
			value: 'Bearer segredo',
		});
	});

	test('a resposta preserva a marca de edição e o diff do que foi enviado', async () => {
		const bg = await bootBackground({ rules: [chain()] });
		await bg.paused(paused());
		await bg.send({
			action: 'approveInterceptionWithEdit',
			requestId: 'r1',
			interceptionEdit: {
				headers: { Accept: '*/*', Authorization: 'Bearer segredo' },
				postData: '{"n":3}',
			},
		});
		expect(JSON.stringify(bg.broadcasts)).not.toContain('Bearer segredo');
		await bg.paused(responsePaused());

		expect(bg.history().r1).toMatchObject({
			status: 200,
			editedAtRuntime: true,
			appliedTypes: ['requestModify', 'breakpoint'],
			requestModified: {
				method: 'PUT',
				headers: { Accept: '*/*', Authorization: '[REDACTED]' },
				postData: '{"n":3}',
			},
		});
		expect(bg.history().r1.isWaiting).toBeFalsy();
		expect(await networkEvents(bg)).toHaveLength(1);
	});

	test('cancelar grava um único evento na sessão, com o motivo', async () => {
		const bg = await bootBackground({ rules: [pauseRule()] });
		await bg.paused(paused());
		expect(await networkEvents(bg)).toHaveLength(0);
		await bg.send({ action: 'cancelInterception', requestId: 'r1' });

		const events = await networkEvents(bg);
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			requestId: 'r1',
			request: { isWaiting: false, captureError: expect.stringContaining('cancelado') },
		});
	});

	test.each(['parar a análise', 'fechar o debugger'])('%s não deixa pendência', async (how) => {
		const bg = await bootBackground({ rules: [pauseRule()] });
		await bg.paused(paused());
		if (how === 'parar a análise') await bg.background._testStopDebugging();
		else {
			for (const listener of bg.onDetach.listeners) {
				listener({ tabId: bg.tabId }, 'canceled_by_user');
			}
		}
		await settle();

		expect(bg.history().r1).toMatchObject({
			isWaiting: false,
			bodyUnavailableReason: 'Análise encerrada antes da chegada da resposta.',
		});
	});
});
