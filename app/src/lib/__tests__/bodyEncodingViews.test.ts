import { describe, expect, test } from 'vitest';
import { buildRuleDraftFromRequest } from '@/domain/quickMock';
import type { InterceptedResponse } from '@/types/intercepted';
import { capturedBodyBytes, detectBodyKind } from '../bodyDetection';
import { aggregateRequests } from '../networkMetrics';

const request = (extra: Partial<InterceptedResponse>): InterceptedResponse => ({
	url: 'https://api.test/x',
	method: 'GET',
	status: 200,
	statusText: 'OK',
	headers: {},
	type: 'XHR',
	timestamp: 1,
	...extra,
});

describe('consumidores do corpo respeitam bodyEncoding', () => {
	test('SVG com caractere fora de Latin-1 é reconstruído em UTF-8', () => {
		const svg = '<svg>☕ é</svg>';
		expect(new TextDecoder().decode(capturedBodyBytes(svg, 'text'))).toBe(svg);
	});

	test('registro antigo sem marcador continua sendo tratado como bytes', () => {
		expect([...capturedBodyBytes('\x89P', undefined)]).toEqual([0x89, 0x50]);
	});

	test('texto não ASCII sem MIME não é confundido com binário', () => {
		expect(detectBodyKind('日本語のテキスト', undefined, undefined, 'text').kind).toBe('plain');
		expect(detectBodyKind('\x89\xff\x00\xfe', undefined, undefined, 'binary')).toMatchObject({
			kind: 'binary',
			totalBytes: 4,
		});
	});

	test('métrica de bytes não infla corpo binário', () => {
		const { totalResourceBytes } = aggregateRequests([
			request({ body: '\xff\xfe', bodyEncoding: 'binary' }),
			request({ body: 'é', bodyEncoding: 'text' }),
		]);
		expect(totalResourceBytes).toBe(4);
	});

	test('Quick Mock recusa corpo binário em vez de gerar mock corrompido', () => {
		const result = buildRuleDraftFromRequest(
			request({ body: '\xff\xfe', bodyEncoding: 'binary' }),
			{ type: 'mock', headerMatchers: [], includeQueryString: false },
		);
		expect(result).toMatchObject({ ok: false, error: { code: 'binary_body' } });
	});
});
