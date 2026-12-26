import type { Protocol } from 'devtools-protocol';
import { describe, expect, it } from 'vitest';
import { describeException, formatConsoleArg, toArgPreview } from '../consoleArgs';
import { redactConsoleArgs } from '../privacy/consoleRedactor';
import { DEFAULT_REDACTION_CONFIG } from '../privacy/defaults';
import { buildViewerHtml } from '../viewerTemplate';

type RemoteObject = Protocol.Runtime.RemoteObject;

const object = (
	description: string,
	properties: Protocol.Runtime.PropertyPreview[],
	overflow = false,
): RemoteObject => ({
	type: 'object',
	description,
	preview: { type: 'object', description, overflow, properties },
});

const step = (value: string) => object('Object', [{ name: 'step', type: 'number', value }]);

const SAMPLES: Array<[string, RemoteObject]> = [
	['texto', { type: 'string', value: 'texto' }],
	['', { type: 'string', value: '' }],
	['1', { type: 'number', value: 1, description: '1' }],
	['false', { type: 'boolean', value: false }],
	['null', { type: 'object', subtype: 'null', value: null }],
	['undefined', { type: 'undefined' }],
	['NaN', { type: 'number', unserializableValue: 'NaN' }],
	['{step: 1}', step('1')],
	['{}', object('Object', [])],
	[
		'{nome: "Ana", extra: null, fn: ƒ, …}',
		object(
			'Object',
			[
				{ name: 'nome', type: 'string', value: 'Ana' },
				{ name: 'extra', type: 'object', subtype: 'null', value: 'null' },
				{ name: 'fn', type: 'function', value: '' },
			],
			true,
		),
	],
	[
		'[1, "b"]',
		object('Array(2)', [
			{ name: '0', type: 'number', value: '1' },
			{ name: '1', type: 'string', value: 'b' },
		]),
	],
	['Pedido {id: 7}', object('Pedido', [{ name: 'id', type: 'number', value: '7' }])],
	[
		'Error: x\n    at a.js:1:1',
		object('Error: x\n    at a.js:1:1', [{ name: 'message', type: 'string', value: 'x' }]),
	],
];

describe('formatConsoleArg', () => {
	it.each(SAMPLES)('mostra %j', (expected, obj) => {
		expect(formatConsoleArg(toArgPreview(obj))).toBe(expected);
	});

	it('o viewer exportado formata do mesmo jeito', () => {
		const html = buildViewerHtml('{}');
		const source = html.slice(
			html.indexOf('function formatConsoleArg('),
			html.indexOf('function eventLabel('),
		);
		const viewerFormat = new Function(`${source}; return formatConsoleArg;`)();
		for (const [expected, obj] of SAMPLES) expect(viewerFormat(toArgPreview(obj))).toBe(expected);
	});

	it('indica que entradas de Map não foram gravadas', () => {
		const map = object('Map(1)', []);
		map.preview!.entries = [{ value: { type: 'number', overflow: false, properties: [] } }];
		expect(formatConsoleArg(toArgPreview(map))).toBe('Map(1) {…}');
	});

	it('oculta segredos identificados pelo nome da propriedade', () => {
		const arg = toArgPreview(
			object('Object', [
				{ name: 'token', type: 'string', value: 'abc123' },
				{ name: 'user', type: 'string', value: 'ana' },
			]),
		);
		const [redacted] = redactConsoleArgs([arg], DEFAULT_REDACTION_CONFIG);
		expect(formatConsoleArg(redacted)).toBe('{token: "[REDACTED]", user: "ana"}');
	});
});

describe('describeException', () => {
	const details = (exception?: RemoteObject): Protocol.Runtime.ExceptionDetails => ({
		exceptionId: 1,
		text: 'Uncaught',
		lineNumber: 0,
		columnNumber: 0,
		...(exception ? { exception } : {}),
	});

	it.each([
		['Uncaught falhou', { type: 'string', value: 'falhou' }],
		['Uncaught undefined', { type: 'undefined' }],
		['Uncaught {step: 1}', step('1')],
		['TypeError: x', { type: 'object', subtype: 'error', description: 'TypeError: x' }],
		['Uncaught', undefined],
	] as Array<[string, RemoteObject | undefined]>)('%s', (expected, exception) => {
		expect(describeException(details(exception))).toBe(expected);
	});
});
