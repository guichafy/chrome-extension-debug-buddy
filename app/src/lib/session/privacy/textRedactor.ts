import { isCardNumber } from './cardNumber';
import { CARD_NUMBER_REGEX, REDACTION_PLACEHOLDER } from './defaults';
import { compileRegexList } from './regexCompiler';

const BARE_NUMBER = /^-?\d[\d.eE+-]*$/;

// Responde se um offset está dentro de uma string JSON. Os offsets chegam em
// ordem crescente, então o texto é varrido uma única vez.
function createStringTracker(text: string): (offset: number) => boolean {
	let position = 0;
	let inString = false;
	return (offset) => {
		for (; position < offset; position++) {
			const char = text[position];
			if (inString && char === '\\') position++;
			else if (char === '"') inString = !inString;
		}
		return inString;
	};
}

/**
 * Troca cada match por `[REDACTED]`. Um número solto em JSON vira a string
 * `"[REDACTED]"`: sem aspas, o documento deixaria de ser JSON válido.
 */
export function redactText(text: string, patterns: string[]): string {
	let out = text;
	const regexes = compileRegexList(patterns, 'g');
	regexes.forEach((regex, index) => {
		const isCard = patterns[index] === CARD_NUMBER_REGEX;
		const source = out;
		const looksLikeJson = /^\s*[[{]/.test(source);
		const isInsideString = createStringTracker(source);
		out = source.replace(regex, (match: string, ...args: unknown[]) => {
			if (match.length === 0) return match;
			if (isCard && !isCardNumber(match)) return match;
			const offset = args.find((arg) => typeof arg === 'number') as number;
			const isJsonNumber = looksLikeJson && BARE_NUMBER.test(match) && !isInsideString(offset);
			return isJsonNumber ? `"${REDACTION_PLACEHOLDER}"` : REDACTION_PLACEHOLDER;
		});
	});
	return out;
}
