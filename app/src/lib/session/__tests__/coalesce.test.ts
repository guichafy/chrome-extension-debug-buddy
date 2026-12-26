import { describe, expect, it } from 'vitest';
import { tryCoalesceConsole } from '../coalesce';
import type { SessionEvent } from '../types';

const ce = (
	overrides: Partial<Extract<SessionEvent, { type: 'console' }>> = {},
): Extract<SessionEvent, { type: 'console' }> => ({
	type: 'console',
	timestamp: 0,
	phaseId: 'p1',
	source: 'app',
	level: 'log',
	args: [{ type: 'string', description: 'hello' }],
	...overrides,
});

describe('tryCoalesceConsole', () => {
	it('coalesce dois consoles idênticos consecutivos', () => {
		const prev = ce({ timestamp: 1 });
		const next = ce({ timestamp: 2 });
		const out = tryCoalesceConsole(prev, next);
		expect(out.coalesced).toBe(true);
		if (out.coalesced) {
			expect(out.event.coalesceCount).toBe(2);
			expect(out.event.timestamp).toBe(1); // primeiro
		}
	});

	it('incrementa coalesceCount quando prev já está coalescido', () => {
		const prev = ce({ timestamp: 1, coalesceCount: 5 });
		const next = ce({ timestamp: 6 });
		const out = tryCoalesceConsole(prev, next);
		expect(out.coalesced).toBe(true);
		if (out.coalesced) expect(out.event.coalesceCount).toBe(6);
	});

	it('não coalesce quando level difere', () => {
		const prev = ce({ level: 'log' });
		const next = ce({ level: 'warn' });
		expect(tryCoalesceConsole(prev, next).coalesced).toBe(false);
	});

	it('não coalesce quando source difere', () => {
		const prev = ce({ source: 'app' });
		const next = ce({ source: 'browser' });
		expect(tryCoalesceConsole(prev, next).coalesced).toBe(false);
	});

	it('não coalesce quando args description difere', () => {
		const prev = ce({ args: [{ type: 'string', description: 'a' }] });
		const next = ce({ args: [{ type: 'string', description: 'b' }] });
		expect(tryCoalesceConsole(prev, next).coalesced).toBe(false);
	});

	it('coalesce ignorando timestamp e stackTrace', () => {
		const prev = ce({
			timestamp: 1,
			stackTrace: { frames: [{ url: 'a.js', lineNumber: 1, columnNumber: 1, functionName: 'f' }] },
		});
		const next = ce({ timestamp: 999 });
		expect(tryCoalesceConsole(prev, next).coalesced).toBe(true);
	});

	it('não coalesce quando prev não é console event', () => {
		const prev: SessionEvent = { type: 'detection', timestamp: 1, phaseId: 'p' };
		const next = ce();
		expect(tryCoalesceConsole(prev, next).coalesced).toBe(false);
	});

	const withPreview = (
		value: string,
		overflow = false,
		type = 'number',
	): Extract<SessionEvent, { type: 'console' }>['args'] => [
		{
			type: 'object',
			description: 'Object',
			preview: { properties: [{ name: 'step', type, value }], overflow },
		},
	];

	it('coalesce objetos com o mesmo conteúdo e não os de conteúdo diferente', () => {
		const prev = ce({ args: withPreview('1') });
		expect(tryCoalesceConsole(prev, ce({ args: withPreview('1') })).coalesced).toBe(true);
		expect(tryCoalesceConsole(prev, ce({ args: withPreview('2') })).coalesced).toBe(false);
	});

	it.each([
		['com propriedades omitidas', withPreview('1', true)],
		['com objeto aninhado', withPreview('Object', false, 'object')],
		['com string abreviada', withPreview('começo…fim', false, 'string')],
		['sem preview', [{ type: 'object' as const, description: 'Object' }]],
	])('não coalesce objeto %s, cujo conteúdo pode diferir', (_, args) => {
		expect(tryCoalesceConsole(ce({ args }), ce({ args })).coalesced).toBe(false);
	});
});
