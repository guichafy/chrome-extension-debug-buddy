import { describe, expect, test } from 'vitest';
import { bootBackground, makeRule, requestPaused, responsePaused, settle } from '@/test/cdpHarness';

const breakpoint = (stage: 'request' | 'response') =>
	makeRule(stage, [{ type: 'breakpoint', enabled: true }]);

const goneInChrome = () => {
	throw new Error('{"code":-32602,"message":"Invalid InterceptionId."}');
};

const pendingIds = async (bg: Awaited<ReturnType<typeof bootBackground>>) =>
	Object.keys(
		(await bg.send<{ pendingInterceptions: object }>({ action: 'getPendingInterceptions' }))
			.pendingInterceptions,
	);

describe('pendência que o Chrome já descartou', () => {
	test.each([
		['approveInterception', 'Fetch.continueRequest', undefined],
		['approveInterceptionWithEdit', 'Fetch.continueRequest', { url: 'https://api.test/y' }],
		['cancelInterception', 'Fetch.failRequest', undefined],
	])('%s no Request stage remove da fila e informa o motivo', async (action, method, edit) => {
		const bg = await bootBackground({ rules: [breakpoint('request')] });
		await bg.paused(requestPaused());
		bg.responders[method] = goneInChrome;

		expect(await bg.send({ action, requestId: 'r1', interceptionEdit: edit })).toMatchObject({
			success: false,
			errorCode: 'interception_gone',
		});
		expect(await pendingIds(bg)).toEqual([]);
	});

	test('o histórico deixa de mostrar a request como aguardando', async () => {
		const bg = await bootBackground({ rules: [breakpoint('response')] });
		await bg.paused(responsePaused());
		bg.responders['Fetch.failRequest'] = goneInChrome;
		await bg.send({ action: 'cancelInterception', requestId: 'r1' });
		await settle();

		expect((await bg.history()).r1).toMatchObject({
			isWaiting: false,
			captureError: 'encerrada pela página antes de ser liberada',
		});
	});

	test('outra falha do CDP mantém a pendência para nova tentativa', async () => {
		const bg = await bootBackground({ rules: [breakpoint('request')] });
		await bg.paused(requestPaused());
		bg.responders['Fetch.continueRequest'] = () => {
			throw new Error('Invalid header');
		};

		const result = await bg.send({ action: 'approveInterception', requestId: 'r1' });
		expect(result.error).toMatch(/Invalid header/);
		expect(result.errorCode).toBeUndefined();
		expect(await pendingIds(bg)).toEqual(['r1']);
	});

	test('duas ações simultâneas não registram a request como encerrada pela página', async () => {
		const bg = await bootBackground({ rules: [breakpoint('response')] });
		await bg.paused(responsePaused());
		const [first, second] = await Promise.all([
			bg.send({ action: 'approveInterception', requestId: 'r1' }),
			bg.send({ action: 'approveInterception', requestId: 'r1' }),
		]);
		await settle();

		expect(first.success).toBe(true);
		expect(second.error).toMatch(/já está sendo liberada/);
		expect((await bg.history()).r1.captureError).toBeUndefined();
	});
});
