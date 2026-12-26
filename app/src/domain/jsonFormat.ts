import { parseJsonBody } from './http';

const JSON_TOKEN_RE = /"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g;
const INDENT = '  ';

// Só strings com escape precisam ser reescritas (`\u00e9` → `é`), como
// `JSON.stringify` faria.
function displayToken(token: string): string {
	return token.startsWith('"') && token.includes('\\') ? JSON.stringify(JSON.parse(token)) : token;
}

/**
 * Indenta um JSON sem passar os valores pelo `number` do JavaScript: inteiros
 * acima de 2^53, `1.0` e `1e400` saem como estão no texto, assim como a ordem das
 * chaves e as chaves repetidas. Lança `SyntaxError` se o texto não for JSON.
 */
export function formatJson(text: string): string {
	parseJsonBody(text);
	const tokens = text.replace(/^\uFEFF/, '').match(JSON_TOKEN_RE) ?? [];
	const out: string[] = [];
	let depth = 0;
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		if (token === '{' || token === '[') {
			const next = tokens[i + 1];
			if (next === '}' || next === ']') {
				out.push(token, next);
				i++;
				continue;
			}
			depth++;
			out.push(token, '\n', INDENT.repeat(depth));
		} else if (token === '}' || token === ']') {
			depth--;
			out.push('\n', INDENT.repeat(depth), token);
		} else if (token === ',') {
			out.push(',\n', INDENT.repeat(depth));
		} else if (token === ':') {
			out.push(': ');
		} else {
			out.push(displayToken(token));
		}
	}
	return out.join('');
}
