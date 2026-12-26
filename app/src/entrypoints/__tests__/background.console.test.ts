import { describe, expect, test } from 'vitest';
import { sessionStore } from '@/lib/session/storage';
import { bootBackground, settle } from '@/test/cdpHarness';

const step = (value: number) => ({
	type: 'object',
	description: 'Object',
	preview: {
		type: 'object',
		description: 'Object',
		overflow: false,
		properties: [{ name: 'step', type: 'number', value: String(value) }],
	},
});

describe('console gravado na sessão', () => {
	test('objetos diferentes viram eventos distintos; iguais são agrupados', async () => {
		const bg = await bootBackground({});
		for (const value of [1, 2, 2]) {
			await bg.emit('Runtime.consoleAPICalled', {
				type: 'log',
				timestamp: Date.now(),
				args: [step(value)],
			});
		}
		const events = (await bg.session())!.events.filter((event) => event.type === 'console');
		expect(events.map((event) => event.coalesceCount ?? 1)).toEqual([1, 2]);
	});

	test('throw de um valor comum registra o valor, já redigido', async () => {
		const bg = await bootBackground({});
		const thrown = {
			type: 'object',
			description: 'Object',
			preview: {
				type: 'object',
				description: 'Object',
				overflow: false,
				properties: [
					{ name: 'code', type: 'number', value: '7' },
					{ name: 'token', type: 'string', value: 'abc123' },
				],
			},
		};
		for (const exception of [{ type: 'string', value: 'falhou' }, thrown]) {
			await bg.emit('Runtime.exceptionThrown', {
				timestamp: Date.now(),
				exceptionDetails: { text: 'Uncaught', exception },
			});
		}
		const messages = (await bg.session())!.events.flatMap((event) =>
			event.type === 'error' ? [event.message] : [],
		);
		expect(messages[0]).toBe('Uncaught falhou');
		expect(messages[1]).toContain('code: 7');
		expect(messages[1]).not.toContain('abc123');
	});
});

describe('excluir a sessão em gravação', () => {
	test('encerra a captura e a sessão não volta', async () => {
		const bg = await bootBackground({});
		const { id } = (await bg.session())!;
		await bg.emit('Runtime.consoleAPICalled', {
			type: 'log',
			timestamp: Date.now(),
			args: [step(1)],
		});
		expect(await bg.send({ action: 'deleteSession', sessionId: id })).toEqual({ ok: true });
		expect(bg.commands.map((command) => command.method)).toContain('Runtime.disable');

		await bg.emit('Runtime.consoleAPICalled', {
			type: 'log',
			timestamp: Date.now(),
			args: [step(2)],
		});
		await settle(300);
		expect(await bg.session()).toBeNull();
		expect(await sessionStore.get(id)).toBeNull();
	});
});
