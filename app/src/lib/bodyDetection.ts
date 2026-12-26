import { type BodyEncoding, bodyToBytes } from '@/domain/http';

// Limita parsing e destaque síncronos no inspector; bodies maiores usam blocos de texto.
export const BODY_FORMAT_LIMIT = 32 * 1024;

export type BodyKind =
	| { kind: 'empty'; reason?: string }
	| { kind: 'image'; mimeType: string }
	| { kind: 'json' }
	| { kind: 'html' }
	| { kind: 'xml' }
	| { kind: 'css' }
	| { kind: 'javascript' }
	| { kind: 'binary'; sampleHex: string; totalBytes: number }
	| { kind: 'plain'; mimeType?: string };

const IMAGE_TYPES = new Set([
	'image/png',
	'image/jpeg',
	'image/jpg',
	'image/gif',
	'image/webp',
	'image/svg+xml',
	'image/x-icon',
]);

const JSON_TYPES = new Set([
	'application/json',
	'application/ld+json',
	'application/manifest+json',
	'application/vnd.api+json',
]);

const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);
const XML_TYPES = new Set(['application/xml', 'text/xml']);
const CSS_TYPES = new Set(['text/css']);
const JS_TYPES = new Set(['application/javascript', 'application/x-javascript', 'text/javascript']);

function looksBinary(body: string, encoding: BodyEncoding): boolean {
	const sampleSize = Math.min(body.length, 1024);
	let nonPrintable = 0;
	for (let i = 0; i < sampleSize; i++) {
		const code = body.charCodeAt(i);
		if (code === 9 || code === 10 || code === 13) continue; // tab, LF, CR
		// Texto decodificado pode ter qualquer caractere fora do ASCII; em string
		// binária, byte alto é sinal de conteúdo não textual.
		if (code < 32 || (encoding === 'text' ? code === 127 : code > 126)) nonPrintable++;
	}
	return sampleSize > 0 && nonPrintable / sampleSize > 0.15;
}

function toHexDump(bytes: Uint8Array, maxBytes = 256): string {
	const len = Math.min(bytes.length, maxBytes);
	const lines: string[] = [];
	for (let offset = 0; offset < len; offset += 16) {
		const chunkBytes: number[] = [];
		for (let j = 0; j < 16 && offset + j < len; j++) {
			chunkBytes.push(bytes[offset + j]);
		}
		const hex = chunkBytes
			.map((b) => b.toString(16).padStart(2, '0'))
			.join(' ')
			.padEnd(48, ' ');
		const ascii = chunkBytes
			.map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
			.join('');
		lines.push(`${offset.toString(16).padStart(8, '0')}  ${hex}  ${ascii}`);
	}
	return lines.join('\n');
}

// Bytes recebidos a partir da string capturada. Registros antigos não têm
// `bodyEncoding` e eram strings binárias, mas mocks e payloads escritos à mão
// podem conter caracteres acima de 0xFF — nesse caso só podem ser texto.
export function capturedBodyBytes(
	body: string,
	encoding: BodyEncoding | undefined,
): Uint8Array<ArrayBuffer> {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: 0x00–0xFF é a faixa de um byte
	const fitsInBytes = /^[\x00-\xff]*$/.test(body);
	return bodyToBytes(body, encoding === 'text' || !fitsInBytes ? 'text' : 'binary');
}

export function detectBodyKind(
	body: string | undefined,
	mimeType: string | undefined,
	bodyUnavailableReason?: string,
	encoding: BodyEncoding = 'binary',
): BodyKind {
	if (body === undefined) {
		return { kind: 'empty', reason: bodyUnavailableReason };
	}
	if (body === '') {
		return { kind: 'empty' };
	}

	const normalizedMime = mimeType?.toLowerCase().split(';')[0]?.trim();

	if (normalizedMime && IMAGE_TYPES.has(normalizedMime)) {
		return { kind: 'image', mimeType: normalizedMime };
	}
	if (normalizedMime && HTML_TYPES.has(normalizedMime)) {
		return { kind: 'html' };
	}
	if (normalizedMime && XML_TYPES.has(normalizedMime)) {
		return { kind: 'xml' };
	}
	if (normalizedMime && CSS_TYPES.has(normalizedMime)) {
		return { kind: 'css' };
	}
	if (normalizedMime && JS_TYPES.has(normalizedMime)) {
		return { kind: 'javascript' };
	}
	if (normalizedMime && (JSON_TYPES.has(normalizedMime) || normalizedMime.endsWith('+json'))) {
		return { kind: 'json' };
	}
	if (normalizedMime?.startsWith('text/')) {
		return { kind: 'plain', mimeType: normalizedMime };
	}

	// Sem MIME explícito: detecta JSON por heurística
	const trimmed = body.length <= BODY_FORMAT_LIMIT ? body.trim() : undefined;
	// Sem MIME, não afirmamos validade de JSON grande nem executamos o parse
	// completo. Preservamos a representação textual (inclusive Unicode).
	if (trimmed === undefined) {
		const beginning = body.trimStart();
		if (beginning.startsWith('{') || beginning.startsWith('[')) {
			return { kind: 'plain', mimeType: normalizedMime };
		}
	}
	if (trimmed !== undefined && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
		try {
			JSON.parse(trimmed);
			return { kind: 'json' };
		} catch {
			// não é JSON válido — segue heurística
		}
	}

	if (looksBinary(body, encoding)) {
		const bytes = capturedBodyBytes(body, encoding);
		return {
			kind: 'binary',
			sampleHex: toHexDump(bytes),
			totalBytes: bytes.length,
		};
	}

	return { kind: 'plain', mimeType: normalizedMime };
}

export function formatByteSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
