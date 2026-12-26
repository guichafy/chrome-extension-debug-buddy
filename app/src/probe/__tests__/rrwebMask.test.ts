import { afterEach, describe, expect, it, vi } from 'vitest';
import { record } from 'rrweb';
import { buildRrwebOptions } from '../rrwebRecorder';

let stop: (() => void) | undefined;

// Grava com o rrweb real: o que importa é o texto que sai nos eventos, não as
// opções montadas.
function recordPage(html: string, maskAllInputs: boolean): () => string {
	document.body.innerHTML = html;
	const events: unknown[] = [];
	stop = record(
		buildRrwebOptions({
			maskTextSelector: '.dbb-mask',
			maskAllInputs,
			recordCanvas: false,
			emit: (event) => events.push(event),
		}),
	);
	return () => JSON.stringify(events);
}

function type(selector: string, value: string): void {
	const field = document.querySelector(selector) as HTMLInputElement;
	field.value = value;
	field.dispatchEvent(new Event('input', { bubbles: true }));
	field.dispatchEvent(new Event('change', { bubbles: true }));
}

afterEach(() => {
	stop?.();
	stop = undefined;
	document.body.innerHTML = '';
});

describe('máscara de inputs na gravação', () => {
	it.each([
		['senha', '<input type="password">'],
		['autocomplete cc-*', '<input autocomplete="cc-number">'],
		['autocomplete com seção', '<input autocomplete="section-a billing cc-csc">'],
		['senha revelada', '<input type="text" autocomplete="current-password">'],
		['name de cvv', '<input name="card_cvv">'],
		['id de cartão', '<input id="cardNumber">'],
		['senha pelo name', '<input name="user[senha]">'],
	])('sem "mascarar todos": %s não aparece no snapshot nem ao digitar', (_label, html) => {
		document.body.innerHTML = html;
		const preenchido = html.replace('<input', '<input value="INICIAL_1"');
		const recorded = recordPage(preenchido, false);
		type('input', 'DIGITADO_2');

		expect(recorded()).not.toContain('INICIAL_1');
		expect(recorded()).not.toContain('DIGITADO_2');
		expect(recorded()).toContain('[REDACTED]');
	});

	it('sem "mascarar todos": campos comuns são gravados como foram digitados', () => {
		const recorded = recordPage('<input name="cidade"><textarea></textarea>', false);
		type('input', 'Recife');
		type('textarea', 'observação');

		expect(recorded()).toContain('Recife');
		expect(recorded()).toContain('observação');
		expect(recorded()).not.toContain('[REDACTED]');
	});

	it.each([
		['text', '<input type="text" value="INICIAL_1">', 'input'],
		['email', '<input type="email" value="INICIAL_1">', 'input'],
		['hidden', '<input type="hidden" value="INICIAL_1">', 'input'],
		['sem type', '<input value="INICIAL_1">', 'input'],
		['textarea', '<textarea>INICIAL_1</textarea>', 'textarea'],
	])('"mascarar todos": %s não aparece no snapshot nem ao digitar', (_label, html, selector) => {
		const recorded = recordPage(html, true);
		type(selector, 'DIGITADO_2');

		expect(recorded()).not.toContain('INICIAL_1');
		expect(recorded()).not.toContain('DIGITADO_2');
		expect(recorded()).toContain('[REDACTED]');
	});

	it('mostra que o campo foi esvaziado', () => {
		const options = buildRrwebOptions({
			maskTextSelector: '.x',
			maskAllInputs: true,
			recordCanvas: false,
			emit: vi.fn(),
		});
		expect(options.maskInputFn?.('', document.createElement('input'))).toBe('');
	});

	it('propaga recordCanvas e o seletor de texto', () => {
		const options = buildRrwebOptions({
			maskTextSelector: '.x',
			maskAllInputs: false,
			recordCanvas: true,
			emit: vi.fn(),
		});
		expect(options.recordCanvas).toBe(true);
		expect(options.maskTextSelector).toBe('.x');
	});
});
