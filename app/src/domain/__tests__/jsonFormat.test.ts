import { describe, expect, test } from 'vitest';
import { formatJson } from '../jsonFormat';

describe('formatJson', () => {
	test.each([
		'{"id":1234567890123456789}',
		'{"v":1.0,"w":1e400,"x":0.1000000000000000055,"y":-0}',
		'{"2":"b","1":"a"}',
		'{"a":1,"a":2}',
	])('mantém os valores e a ordem de %s', (text) => {
		expect(formatJson(text).replace(/\s/g, '')).toBe(text);
	});

	test.each([
		{ a: 1, b: [1, 2, { c: null }], d: {}, e: [], f: 'x: [1], {y}', g: 'a "b" \\ \n é', h: true },
		[],
		{},
		[[], [{}]],
		'texto',
		12,
		null,
	])('indenta como JSON.stringify: %j', (value) => {
		const expected = JSON.stringify(value, null, 2);
		expect(formatJson(JSON.stringify(value))).toBe(expected);
		expect(formatJson(expected)).toBe(expected);
	});

	test('mostra os caracteres de strings escapadas e aceita BOM', () => {
		expect(formatJson('\uFEFF{"nome":"Jos\\u00e9","url":"a\\/b"}')).toBe(
			'{\n  "nome": "José",\n  "url": "a/b"\n}',
		);
	});

	test.each(['{"a":', '{a:1}', '', '[1,]'])('recusa texto que não é JSON: %j', (text) => {
		expect(() => formatJson(text)).toThrow(SyntaxError);
	});
});
