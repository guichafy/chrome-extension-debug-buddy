import { describe, expect, test } from 'vitest';
import type { InterceptedResponse } from '@/types/intercepted';
import { buildRuleDraftFromRequest, type BuildRuleDraftOptions } from '../quickMock';

const baseRequest = (overrides: Partial<InterceptedResponse> = {}): InterceptedResponse => ({
	url: 'https://api.example.com/users?page=1',
	method: 'GET',
	status: 200,
	statusText: 'OK',
	headers: { 'content-type': 'application/json' },
	type: 'XHR',
	timestamp: 1_700_000_000_000,
	mimeType: 'application/json',
	body: '{"ok":true}',
	response: {
		headers: { 'content-type': 'application/json' },
		body: '{"ok":true}',
	},
	request: {
		headers: { authorization: 'Bearer secret', accept: 'application/json' },
	},
	...overrides,
});

const baseOptions = (overrides: Partial<BuildRuleDraftOptions> = {}): BuildRuleDraftOptions => ({
	type: 'mock',
	headerMatchers: [],
	includeQueryString: false,
	...overrides,
});

describe('buildRuleDraftFromRequest — estágio', () => {
	test.each([
		['mock', 'request'],
		['requestDelay', 'request'],
		['transform', 'response'],
		['breakpoint', 'response'],
	] as const)('%s nasce no estágio %s', (type, stage) => {
		const result = buildRuleDraftFromRequest(baseRequest(), baseOptions({ type }));
		if (!result.ok) throw new Error('esperava ok');
		expect(result.draft.stage).toBe(stage);
	});

	test('mock condicionado a header de resposta precisa do estágio response', () => {
		const result = buildRuleDraftFromRequest(
			baseRequest(),
			baseOptions({
				headerMatchers: [{ headerType: 'response', name: 'x-env', value: 'staging' }],
			}),
		);
		if (!result.ok) throw new Error('esperava ok');
		expect(result.draft.stage).toBe('response');
	});
});

describe('buildRuleDraftFromRequest — matchers compartilhados', () => {
	test('gera matchers de URL (host+pathname) e método para todos os types', () => {
		for (const type of ['mock', 'breakpoint', 'transform', 'requestDelay'] as const) {
			const result = buildRuleDraftFromRequest(baseRequest(), baseOptions({ type }));
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			expect(result.draft.matchers).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						type: 'url',
						pattern: 'api.example.com/users',
						isRegex: false,
						enabled: true,
					}),
					expect.objectContaining({ type: 'method', method: 'GET', enabled: true }),
				]),
			);
		}
	});

	test('ignora query string por padrão', () => {
		const result = buildRuleDraftFromRequest(baseRequest(), baseOptions());
		if (!result.ok) throw new Error('esperava ok');
		const url = result.draft.matchers.find((m) => m.type === 'url');
		expect(url && 'pattern' in url ? url.pattern : '').not.toContain('page=1');
	});

	test('inclui query string quando includeQueryString=true', () => {
		const result = buildRuleDraftFromRequest(
			baseRequest(),
			baseOptions({ includeQueryString: true }),
		);
		if (!result.ok) throw new Error('esperava ok');
		const url = result.draft.matchers.find((m) => m.type === 'url');
		expect(url && 'pattern' in url ? url.pattern : '').toContain('page=1');
	});

	test('inclui header matcher selecionado manualmente', () => {
		const result = buildRuleDraftFromRequest(
			baseRequest(),
			baseOptions({
				headerMatchers: [{ headerType: 'request', name: 'accept', value: 'application/json' }],
			}),
		);
		if (!result.ok) throw new Error('esperava ok');
		expect(result.draft.matchers).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: 'header',
					headerType: 'request',
					name: 'accept',
					value: 'application/json',
					enabled: true,
				}),
			]),
		);
	});
});

describe('buildRuleDraftFromRequest — type=mock', () => {
	test('action mock reusa status, headers, body e mimeType reais', () => {
		const result = buildRuleDraftFromRequest(baseRequest(), baseOptions({ type: 'mock' }));
		if (!result.ok) throw new Error('esperava ok');
		expect(result.draft.actions[0]).toMatchObject({
			type: 'mock',
			enabled: true,
			status: 200,
			headers: { 'content-type': 'application/json' },
			body: '{"ok":true}',
			contentType: 'application/json',
			statusPhrase: 'OK',
		});
	});

	test('nome derivado de host+pathname com prefixo "Mock para"', () => {
		const result = buildRuleDraftFromRequest(baseRequest(), baseOptions({ type: 'mock' }));
		if (!result.ok) throw new Error('esperava ok');
		expect(result.draft.name).toBe('Mock para api.example.com/users');
	});

	test('aceita body undefined (não inclui campo body no action)', () => {
		const req = baseRequest({
			body: undefined,
			response: { headers: { 'content-type': 'text/plain' } },
		});
		const result = buildRuleDraftFromRequest(req, baseOptions({ type: 'mock' }));
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect('body' in result.draft.actions[0]).toBe(false);
	});

	test('preserva body vazio capturado', () => {
		const req = baseRequest({
			body: '',
			response: { headers: {}, body: '' },
		});
		const result = buildRuleDraftFromRequest(req, baseOptions({ type: 'mock' }));
		if (!result.ok) throw new Error('esperava ok');
		expect(result.draft.actions[0]).toMatchObject({ type: 'mock', body: '' });
	});
});

describe('buildRuleDraftFromRequest — type=breakpoint', () => {
	test('action breakpoint default sem descrição, prefixo de nome correto', () => {
		const result = buildRuleDraftFromRequest(baseRequest(), baseOptions({ type: 'breakpoint' }));
		if (!result.ok) throw new Error('esperava ok');
		expect(result.draft.actions[0]).toEqual({ type: 'breakpoint', enabled: true, description: '' });
		expect(result.draft.name).toBe('Breakpoint para api.example.com/users');
	});
});

describe('buildRuleDraftFromRequest — type=transform', () => {
	test('action transform default modo declarative com operations vazias', () => {
		const result = buildRuleDraftFromRequest(baseRequest(), baseOptions({ type: 'transform' }));
		if (!result.ok) throw new Error('esperava ok');
		expect(result.draft.actions[0]).toEqual({
			type: 'transform',
			enabled: true,
			mode: 'declarative',
			operations: [],
		});
		expect(result.draft.name).toBe('Transform para api.example.com/users');
	});
});

describe('buildRuleDraftFromRequest — type=requestDelay', () => {
	test('action requestDelay default 1000ms, prefixo de nome "Latência"', () => {
		const result = buildRuleDraftFromRequest(baseRequest(), baseOptions({ type: 'requestDelay' }));
		if (!result.ok) throw new Error('esperava ok');
		expect(result.draft.actions[0]).toEqual({ type: 'requestDelay', enabled: true, timeMs: 1000 });
		expect(result.draft.name).toBe('Latência para api.example.com/users');
	});
});

describe('buildRuleDraftFromRequest — erros', () => {
	test('falha quando captureError presente', () => {
		const result = buildRuleDraftFromRequest(
			baseRequest({ captureError: 'Net::ERR_FAILED' }),
			baseOptions(),
		);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error.code).toBe('capture_error');
		expect(result.error.message).toContain('Net::ERR_FAILED');
	});

	test('falha quando método ausente (não fabrica ANY)', () => {
		const req = baseRequest();
		(req as { method?: string }).method = undefined;
		const result = buildRuleDraftFromRequest(req, baseOptions());
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error.code).toBe('method_missing');
	});

	test('falha quando header selecionado não tem valor', () => {
		const result = buildRuleDraftFromRequest(
			baseRequest(),
			baseOptions({
				headerMatchers: [{ headerType: 'request', name: 'accept', value: '' }],
			}),
		);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error.code).toBe('header_value_missing');
	});
});

describe('buildRuleDraftFromRequest — conteúdo ocultado pela privacidade', () => {
	const redacted = baseRequest({
		body: '{"token":"[REDACTED]","ok":true}',
		response: {
			headers: { 'content-type': 'application/json', 'set-cookie': '[REDACTED]' },
			body: '{"token":"[REDACTED]","ok":true}',
		},
	});

	test('avisa sobre o corpo e deixa de fora headers ocultados', () => {
		const result = buildRuleDraftFromRequest(redacted, baseOptions());
		if (!result.ok) throw new Error('esperava ok');
		expect(result.draft.actions[0]).toMatchObject({
			headers: { 'content-type': 'application/json' },
		});
		expect(result.draft.actions[0]).not.toHaveProperty('headers.set-cookie');
		expect(result.notice).toContain('[REDACTED]');
		expect(result.notice).toContain('set-cookie');
	});

	test('sem conteúdo ocultado, ou sem cópia da resposta, não há aviso', () => {
		expect(buildRuleDraftFromRequest(baseRequest(), baseOptions())).not.toHaveProperty('notice');
		expect(
			buildRuleDraftFromRequest(redacted, baseOptions({ type: 'transform' })),
		).not.toHaveProperty('notice');
	});

	test('recusa condição de header com valor ocultado', () => {
		const result = buildRuleDraftFromRequest(
			baseRequest(),
			baseOptions({
				headerMatchers: [{ headerType: 'request', name: 'cookie', value: '[REDACTED]' }],
			}),
		);
		expect(result).toMatchObject({ ok: false, error: { code: 'header_value_redacted' } });
	});
});

describe('buildRuleDraftFromRequest — request pausada antes do envio', () => {
	test('gera um mock editável e avisa que não há resposta capturada', () => {
		const result = buildRuleDraftFromRequest(
			baseRequest({
				status: 0,
				statusText: '',
				headers: {},
				body: undefined,
				mimeType: undefined,
				isWaiting: true,
				response: { headers: {} },
			}),
			baseOptions(),
		);
		if (!result.ok) throw new Error('esperava ok');
		expect(result.draft.actions[0]).toEqual({
			type: 'mock',
			enabled: true,
			status: 200,
			headers: {},
		});
		expect(result.notice).toMatch(/ainda não teve resposta/);
	});
});
