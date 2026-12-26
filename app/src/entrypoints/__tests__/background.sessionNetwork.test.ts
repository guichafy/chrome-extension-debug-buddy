import { describe, expect, test } from 'vitest';
import type { InterceptedResponse } from '@/types/intercepted';
import type { Rule } from '@/types/rules';
import {
	type BackgroundHarness,
	bootBackground,
	makeRule,
	requestPaused,
	responsePaused,
} from '@/test/cdpHarness';

const mock = { type: 'mock' as const, enabled: true, status: 201, headers: {}, body: '{"m":1}' };
const transform = {
	type: 'transform' as const,
	enabled: true,
	mode: 'declarative' as const,
	operations: [{ id: 'op1', type: 'replace' as const, path: '$.real', value: '2' }],
};
const modify = {
	type: 'requestModify' as const,
	enabled: true,
	setHeaders: { 'X-A': '1' },
};

const fail = (message: string) => () => {
	throw new Error(message);
};

async function networkEvents(bg: BackgroundHarness) {
	const session = await bg.session();
	return session!.events.filter((event) => event.type === 'network');
}

// Todo desfecho de uma request precisa virar exatamente um evento da sessão, com
// o mesmo conteúdo do histórico — senão o replay omite justo o que foi alterado.
describe('cada desfecho gera um evento de rede na sessão', () => {
	const cases: Array<{
		name: string;
		rules: Rule[];
		run: (bg: BackgroundHarness) => Promise<void>;
		expected: Partial<InterceptedResponse>;
	}> = [
		{
			name: 'mock no Request stage',
			rules: [makeRule('request', [mock])],
			run: (bg) => bg.paused(requestPaused()),
			expected: { status: 201, isMocked: true },
		},
		{
			name: 'block',
			rules: [makeRule('request', [{ type: 'block', enabled: true, errorReason: 'Failed' }])],
			run: (bg) => bg.paused(requestPaused()),
			expected: { status: 0, appliedTypes: ['block'] },
		},
		{
			name: 'mock no Response stage',
			rules: [makeRule('response', [mock])],
			run: (bg) => bg.paused(responsePaused()),
			expected: { status: 201, isMocked: true },
		},
		{
			name: 'transform',
			rules: [makeRule('response', [transform])],
			run: (bg) => bg.paused(responsePaused()),
			expected: { isTransformed: true, appliedTypes: ['transform'] },
		},
		{
			name: 'transform que falha',
			rules: [makeRule('response', [transform])],
			run: async (bg) => {
				bg.responders['Fetch.getResponseBody'] = () => ({ body: 'texto', base64Encoded: false });
				await bg.paused(responsePaused());
			},
			expected: { captureError: expect.stringMatching(/^Transform falhou/) as unknown as string },
		},
		{
			name: 'falha ao capturar o corpo',
			rules: [makeRule('request', [modify])],
			run: async (bg) => {
				await bg.paused(requestPaused());
				bg.responders['Fetch.getResponseBody'] = fail('sem corpo');
				await bg.paused(responsePaused());
			},
			expected: {
				appliedTypes: ['requestModify'],
				captureError: expect.stringContaining('sem corpo') as unknown as string,
			},
		},
		{
			name: 'regra que falha no Request stage',
			rules: [makeRule('request', [modify])],
			run: async (bg) => {
				bg.responders['Fetch.continueRequest'] = fail('Invalid header');
				await bg.paused(requestPaused());
			},
			expected: {
				status: 0,
				appliedTypes: ['requestModify'],
				captureError: expect.stringMatching(
					/^Falha ao aplicar regra: .*Invalid header/,
				) as unknown as string,
			},
		},
	];

	test.each(cases)('$name', async ({ rules, run, expected }) => {
		const bg = await bootBackground({ rules });
		await run(bg);

		expect(bg.history().r1).toMatchObject(expected);
		const events = await networkEvents(bg);
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({ requestId: 'r1', request: expected });
	});

	test('falha no Request stage aborta a request para a página', async () => {
		const bg = await bootBackground({ rules: [makeRule('request', [modify])] });
		bg.responders['Fetch.continueRequest'] = fail('Invalid header');
		await bg.paused(requestPaused());
		expect(bg.releases().at(-1)).toEqual({
			method: 'Fetch.failRequest',
			params: { requestId: 'r1', errorReason: 'Failed' },
		});
	});

	test('request encerrada pela página durante o atraso não acusa a regra', async () => {
		const bg = await bootBackground({
			rules: [makeRule('request', [{ type: 'requestDelay', enabled: true, timeMs: 1 }])],
		});
		bg.responders['Fetch.continueRequest'] = fail('Invalid InterceptionId.');
		await bg.paused(requestPaused());
		expect(bg.history().r1.captureError).toBe('encerrada pela página antes de ser liberada');
		expect(bg.releases().map((release) => release.method)).not.toContain('Fetch.failRequest');
	});
});
