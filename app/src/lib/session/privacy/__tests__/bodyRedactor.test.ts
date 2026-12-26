import { describe, expect, it } from 'vitest';
import { redactBody } from '../bodyRedactor';
import { DEFAULT_REDACTION_CONFIG } from '../defaults';

describe('redactBody', () => {
	it('redige JWT', () => {
		const jwt =
			'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
		const out = redactBody(`token=${jwt}&user=foo`, DEFAULT_REDACTION_CONFIG);
		expect(out).toContain('[REDACTED]');
		expect(out).not.toContain(jwt);
		expect(out).toContain('user=foo');
	});

	it('redige card PAN', () => {
		const out = redactBody('pan=4111 1111 1111 1111', DEFAULT_REDACTION_CONFIG);
		expect(out).toContain('[REDACTED]');
		expect(out).not.toMatch(/4111 1111/);
	});

	it('redige "password":"..." em JSON', () => {
		const out = redactBody(
			'{"username":"alice","password":"hunter2","keep":"yes"}',
			DEFAULT_REDACTION_CONFIG,
		);
		expect(out).toContain('[REDACTED]');
		expect(out).toContain('alice');
		expect(out).toContain('keep');
		expect(out).not.toContain('hunter2');
	});

	it('redige múltiplas ocorrências (flag g)', () => {
		const jwt = 'eyJabc.eyJdef.signed1234567890_abcdefghij';
		const text = `${jwt} pediu, ${jwt} retornou`;
		const out = redactBody(text, {
			...DEFAULT_REDACTION_CONFIG,
			bodyRegex: ['eyJ[a-zA-Z0-9_-]+\\.eyJ[a-zA-Z0-9_-]+\\.[a-zA-Z0-9_-]{10,}'],
		});
		expect(out.match(/\[REDACTED\]/g)?.length).toBe(2);
	});

	it('respeita enabled=false', () => {
		const text = '{"password":"hunter2"}';
		const out = redactBody(text, { ...DEFAULT_REDACTION_CONFIG, enabled: false });
		expect(out).toBe(text);
	});

	it('lança SyntaxError em regex inválida', () => {
		expect(() =>
			redactBody('foo', { ...DEFAULT_REDACTION_CONFIG, bodyRegex: ['(broken'] }),
		).toThrow(SyntaxError);
	});

	const redact = (text: string) => redactBody(text, DEFAULT_REDACTION_CONFIG);

	it('mantém timestamps, IDs e números decimais longos', () => {
		const body = JSON.stringify({
			createdAt: 1700000000000,
			id: 1234567890123456,
			uuid: '550e8400-e29b-41d4-a716-446655440000',
			ratio: 0.4111111111111111,
			dates: '2023-10-05 2023-10-06',
			phone: '5511 99999 1234 5511',
		});
		expect(redact(body)).toBe(body);
	});

	it('redige cartões das bandeiras comuns, com ou sem separador', () => {
		for (const pan of [
			'4111111111111111',
			'5555-5555-5555-4444',
			'2223003122003222',
			'378282246310005',
			'3782 822463 10005',
			'30569309025904',
			'6362970000457013',
			'6062825624254001',
		]) {
			expect(redact(`cartão ${pan}, ok`), pan).toBe('cartão [REDACTED], ok');
		}
	});

	it('o JSON continua válido, com as chaves e o restante intactos', () => {
		const body =
			'{"password": "a\\"b", "token":"t", "pan": 4111111111111111, "list":[4111111111111111,2], "note":"nº 4111111111111111, fim"}';
		expect(JSON.parse(redact(body))).toEqual({
			password: '[REDACTED]',
			token: '[REDACTED]',
			pan: '[REDACTED]',
			list: ['[REDACTED]', 2],
			note: 'nº [REDACTED], fim',
		});
	});

	it('é idempotente', () => {
		const once = redact('{"password":"x","pan":4111111111111111}');
		expect(redact(once)).toBe(once);
	});
});
