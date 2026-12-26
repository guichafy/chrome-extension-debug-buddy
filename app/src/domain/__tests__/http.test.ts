import { describe, expect, test } from 'vitest';
import {
	decodeBodyBytes,
	encodeBody,
	encodeBodyToBase64,
	getBodyUnavailableReason,
	getCaptureBodyUnavailableReason,
	getHttpStatusPhrase,
	getMimeTypeFromHeaders,
	getOptionalMimeTypeFromHeaders,
	headersArrayToRecord,
	headersRecordToArray,
	toCdpResponsePhrase,
	validateMockBody,
	withUtf8Charset,
} from '../http';

describe('dominio HTTP', () => {
	test('identifica respostas que nao podem ter body', () => {
		expect(getBodyUnavailableReason('HEAD', 200)).toBe(
			'Requisicoes HEAD nao possuem corpo de resposta.',
		);
		expect(getBodyUnavailableReason('GET', 101)).toBe(
			'Respostas informativas 101 nao possuem corpo disponivel.',
		);
		expect(getBodyUnavailableReason('GET', 204)).toBe('Resposta 204 nao possui corpo disponivel.');
		expect(getBodyUnavailableReason('GET', 205)).toBe('Resposta 205 nao possui corpo disponivel.');
		expect(getBodyUnavailableReason('GET', 304)).toBe('Resposta 304 nao possui corpo disponivel.');
	});

	test('permite body em cenarios HTTP validos fora das proibicoes explicitas', () => {
		expect(getBodyUnavailableReason('OPTIONS', 200)).toBeUndefined();
		expect(getBodyUnavailableReason('GET', 201)).toBeUndefined();
		expect(getBodyUnavailableReason('GET', 301)).toBeUndefined();
		expect(getBodyUnavailableReason('POST', 404)).toBeUndefined();
	});

	test('trata redirects como corpo nao capturavel pelo CDP sem invalidar mock HTTP', () => {
		expect(getCaptureBodyUnavailableReason('GET', 301)).toBe(
			'Redirect 301 nao possui corpo capturavel via Fetch.getResponseBody.',
		);
		expect(getCaptureBodyUnavailableReason('GET', 302)).toBe(
			'Redirect 302 nao possui corpo capturavel via Fetch.getResponseBody.',
		);
		expect(validateMockBody('GET', 301, 'moved')).toEqual({
			shouldSendBody: true,
			body: 'moved',
		});
	});

	test('valida body de mock sem confundir ausencia com string vazia', () => {
		expect(validateMockBody('GET', 200, undefined)).toEqual({ shouldSendBody: false });
		expect(validateMockBody('GET', 200, '')).toEqual({ shouldSendBody: true, body: '' });
		expect(validateMockBody('OPTIONS', 201, '{"ok":true}')).toEqual({
			shouldSendBody: true,
			body: '{"ok":true}',
		});
	});

	test('bloqueia body de mock quando o metodo/status nao permite conteudo', () => {
		expect(() => validateMockBody('HEAD', 200, 'x')).toThrow('Mock HEAD 200 nao pode definir body');
		expect(() => validateMockBody('GET', 204, '')).toThrow('Mock GET 204 nao pode definir body');
		expect(() => validateMockBody('GET', 304, 'cached')).toThrow(
			'Mock GET 304 nao pode definir body',
		);
	});

	test('resolve status phrase conhecido ou phrase explicito sem usar Unknown', () => {
		expect(getHttpStatusPhrase(201)).toBe('Created');
		expect(getHttpStatusPhrase(299, 'Custom Done')).toBe('Custom Done');
		expect(getHttpStatusPhrase(299)).toBe('');
		expect(toCdpResponsePhrase('')).toBe(' ');
		expect(toCdpResponsePhrase('OK')).toBe('OK');
	});

	test('converte headers entre formatos CDP e record sem fallback silencioso', () => {
		const array = [
			{ name: 'Content-Type', value: 'application/json; charset=utf-8' },
			{ name: 'X-Test', value: 'ok' },
		];
		expect(headersArrayToRecord(array)).toEqual({
			'Content-Type': 'application/json; charset=utf-8',
			'X-Test': 'ok',
		});
		expect(headersRecordToArray({ A: '1', B: '2' })).toEqual([
			{ name: 'A', value: '1' },
			{ name: 'B', value: '2' },
		]);
		expect(getMimeTypeFromHeaders(array)).toBe('application/json');
		expect(() => getMimeTypeFromHeaders([])).toThrow('Header Content-Type ausente');
		expect(getOptionalMimeTypeFromHeaders([])).toBeUndefined();
	});

	test('codifica body textual em base64 preservando unicode', () => {
		expect(encodeBodyToBase64('ola mundo')).toBe('b2xhIG11bmRv');
		expect(encodeBodyToBase64('acao')).toBe('YWNhbw==');
	});

	describe('decodeBodyBytes', () => {
		const utf8 = (text: string) => new TextEncoder().encode(text);

		test('decodifica UTF-8 com e sem charset declarado', () => {
			expect(decodeBodyBytes(utf8('ação'), 'application/json')).toEqual({
				body: 'ação',
				bodyEncoding: 'text',
			});
			expect(decodeBodyBytes(utf8('ação'), undefined).body).toBe('ação');
		});

		test('respeita o charset declarado, inclusive entre aspas', () => {
			const bytes = Uint8Array.from([0x61, 0xe7, 0xe3, 0x6f]);
			expect(decodeBodyBytes(bytes, 'text/html; Charset="ISO-8859-1"')).toEqual({
				body: 'ação',
				bodyEncoding: 'text',
			});
		});

		test('BOM vence o charset declarado e é preservado', () => {
			const bytes = Uint8Array.from([0xff, 0xfe, 0x61, 0x00]);
			expect(decodeBodyBytes(bytes, 'text/plain; charset=utf-8').body).toBe('\uFEFFa');
		});

		test('bytes que não são texto válido viram string binária, nunca U+FFFD', () => {
			const bytes = Uint8Array.from([0x61, 0xe7, 0xff]);
			expect(decodeBodyBytes(bytes, 'text/plain')).toEqual({
				body: 'a\xe7\xff',
				bodyEncoding: 'binary',
			});
			expect(decodeBodyBytes(utf8('é'), 'image/png')).toEqual({
				body: '\xc3\xa9',
				bodyEncoding: 'binary',
			});
		});

		test('SVG é texto', () => {
			expect(decodeBodyBytes(utf8('<svg>é</svg>'), 'image/svg+xml').bodyEncoding).toBe('text');
		});
	});

	test('encodeBody respeita a representação e recusa caractere fora de byte em binário', () => {
		expect(encodeBody('\xff\x00', 'binary')).toBe('/wA=');
		expect(encodeBody('é', 'text')).toBe('w6k=');
		expect(() => encodeBody('☕', 'binary')).toThrow('corpo binario');
	});

	test('withUtf8Charset só troca charset declarado diferente de UTF-8', () => {
		expect(withUtf8Charset({ 'content-type': 'text/html; charset=latin1; x=1' })).toEqual({
			'content-type': 'text/html; charset=utf-8; x=1',
		});
		const untouched = { 'content-type': 'text/html; charset=UTF-8', a: 'b' };
		expect(withUtf8Charset(untouched)).toEqual(untouched);
		expect(withUtf8Charset({ 'content-type': 'text/html' })).toEqual({
			'content-type': 'text/html',
		});
	});
});
