export interface HeaderEntry {
	name: string;
	value: string;
}

const STATUS_PHRASES: Record<number, string> = {
	100: 'Continue',
	101: 'Switching Protocols',
	102: 'Processing',
	103: 'Early Hints',
	200: 'OK',
	201: 'Created',
	202: 'Accepted',
	203: 'Non-Authoritative Information',
	204: 'No Content',
	205: 'Reset Content',
	206: 'Partial Content',
	207: 'Multi-Status',
	208: 'Already Reported',
	226: 'IM Used',
	300: 'Multiple Choices',
	301: 'Moved Permanently',
	302: 'Found',
	303: 'See Other',
	304: 'Not Modified',
	305: 'Use Proxy',
	307: 'Temporary Redirect',
	308: 'Permanent Redirect',
	400: 'Bad Request',
	401: 'Unauthorized',
	402: 'Payment Required',
	403: 'Forbidden',
	404: 'Not Found',
	405: 'Method Not Allowed',
	406: 'Not Acceptable',
	407: 'Proxy Authentication Required',
	408: 'Request Timeout',
	409: 'Conflict',
	410: 'Gone',
	411: 'Length Required',
	412: 'Precondition Failed',
	413: 'Content Too Large',
	414: 'URI Too Long',
	415: 'Unsupported Media Type',
	416: 'Range Not Satisfiable',
	417: 'Expectation Failed',
	418: "I'm a Teapot",
	421: 'Misdirected Request',
	422: 'Unprocessable Content',
	423: 'Locked',
	424: 'Failed Dependency',
	425: 'Too Early',
	426: 'Upgrade Required',
	428: 'Precondition Required',
	429: 'Too Many Requests',
	431: 'Request Header Fields Too Large',
	451: 'Unavailable For Legal Reasons',
	500: 'Internal Server Error',
	501: 'Not Implemented',
	502: 'Bad Gateway',
	503: 'Service Unavailable',
	504: 'Gateway Timeout',
	505: 'HTTP Version Not Supported',
	506: 'Variant Also Negotiates',
	507: 'Insufficient Storage',
	508: 'Loop Detected',
	510: 'Not Extended',
	511: 'Network Authentication Required',
};

// Frase do status: a recebida, a padrão da tabela ou '' quando não existe
// nenhuma. HTTP/2 e HTTP/3 não transmitem frase, então a ausência em códigos
// como 419 ou 520 é um dado legítimo — não um erro, nem motivo para inventar.
export function getHttpStatusPhrase(statusCode: number, explicitPhrase?: string): string {
	return explicitPhrase?.trim() || (STATUS_PHRASES[statusCode] ?? '');
}

// `Fetch.fulfillRequest` rejeita frase ausente ou vazia para status fora da
// tabela do Chromium. Um espaço é aceito e chega à página como `statusText ""`.
export function toCdpResponsePhrase(statusPhrase: string): string {
	return statusPhrase === '' ? ' ' : statusPhrase;
}

export function getBodyUnavailableReason(method: string, statusCode: number): string | undefined {
	const normalizedMethod = method.toUpperCase();
	if (normalizedMethod === 'HEAD') {
		return 'Requisicoes HEAD nao possuem corpo de resposta.';
	}

	if (statusCode >= 100 && statusCode < 200) {
		return `Respostas informativas ${statusCode} nao possuem corpo disponivel.`;
	}

	if (statusCode === 204 || statusCode === 205 || statusCode === 304) {
		return `Resposta ${statusCode} nao possui corpo disponivel.`;
	}

	return undefined;
}

export function getCaptureBodyUnavailableReason(
	method: string,
	statusCode: number,
): string | undefined {
	const protocolReason = getBodyUnavailableReason(method, statusCode);
	if (protocolReason) return protocolReason;

	if (statusCode >= 300 && statusCode < 400) {
		return `Redirect ${statusCode} nao possui corpo capturavel via Fetch.getResponseBody.`;
	}

	return undefined;
}

export function validateMockBody(
	method: string,
	statusCode: number,
	body: string | undefined,
): { shouldSendBody: false } | { shouldSendBody: true; body: string } {
	if (body === undefined) return { shouldSendBody: false };

	const reason = getBodyUnavailableReason(method, statusCode);
	if (reason) {
		throw new Error(`Mock ${method.toUpperCase()} ${statusCode} nao pode definir body: ${reason}`);
	}

	return { shouldSendBody: true, body };
}

// Como a string do corpo representa os bytes recebidos:
//   - 'text'   : texto decodificado (cada unidade é um caractere);
//   - 'binary' : "string binária" (cada unidade 0x00–0xFF é um byte).
// Sem este marcador não há como saber se `Ã£` é texto ou os bytes de `ã`.
export type BodyEncoding = 'text' | 'binary';

export interface DecodedBody {
	body: string;
	bodyEncoding: BodyEncoding;
}

const BINARY_MIME_RE =
	/^(image\/(?!svg\+xml)|audio\/|video\/|font\/|application\/(pdf|zip|gzip|x-gzip|wasm|x-protobuf|protobuf|grpc|x-font|font))/;

function bytesToBinaryString(bytes: Uint8Array): string {
	let out = '';
	for (const byte of bytes) out += String.fromCharCode(byte);
	return out;
}

function charsetFromBom(bytes: Uint8Array): string | undefined {
	if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
	return undefined;
}

const CHARSET_RE = /(;\s*charset\s*=\s*)("[^"]*"|[^\s;]+)/i;

function charsetFromContentType(contentType: string | undefined): string | undefined {
	const raw = contentType?.match(CHARSET_RE)?.[2];
	return raw?.replace(/"/g, '').trim().toLowerCase();
}

/** `JSON.parse` que aceita o BOM inicial, comum em respostas de servidores .NET. */
export function parseJsonBody(body: string): unknown {
	return JSON.parse(body.startsWith('\uFEFF') ? body.slice(1) : body);
}

// Decodifica os bytes do corpo como o navegador faria: BOM > charset declarado >
// UTF-8. Bytes que não formam texto válido nesse charset são preservados como
// string binária — nunca trocados por U+FFFD, que esconderia o conteúdo real.
export function decodeBodyBytes(bytes: Uint8Array, contentType: string | undefined): DecodedBody {
	const mimeType = contentType?.split(';')[0].trim().toLowerCase() ?? '';
	if (!BINARY_MIME_RE.test(mimeType)) {
		const charset = charsetFromBom(bytes) ?? charsetFromContentType(contentType) ?? 'utf-8';
		try {
			// ignoreBOM mantém o U+FEFF no texto: reenviar o corpo não o perde.
			const decoder = new TextDecoder(charset, { fatal: true, ignoreBOM: true });
			return { body: decoder.decode(bytes), bodyEncoding: 'text' };
		} catch {
			// Charset desconhecido ou bytes inválidos: segue como binário (sem perda).
		}
	}
	return { body: bytesToBinaryString(bytes), bodyEncoding: 'binary' };
}

export function base64ToBytes(base64: string): Uint8Array {
	return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

export function bodyToBytes(body: string, encoding: BodyEncoding): Uint8Array<ArrayBuffer> {
	if (encoding === 'text') return new TextEncoder().encode(body);
	const bytes = new Uint8Array(body.length);
	for (let i = 0; i < body.length; i++) {
		const code = body.charCodeAt(i);
		if (code > 0xff) {
			throw new Error(
				`Caractere "${body[i]}" (posicao ${i}) nao pode ser representado em um corpo binario`,
			);
		}
		bytes[i] = code;
	}
	return bytes;
}

export function encodeBody(body: string, encoding: BodyEncoding): string {
	return btoa(bytesToBinaryString(bodyToBytes(body, encoding)));
}

export function encodeBodyToBase64(body: string): string {
	return encodeBody(body, 'text');
}

// Texto alterado sempre sai em UTF-8 (única saída do TextEncoder). Se o
// Content-Type declara outro charset, ele precisa acompanhar — senão a página
// decodificaria os bytes errados.
export function withUtf8Charset(headers: Record<string, string>): Record<string, string> {
	const result = { ...headers };
	for (const [name, value] of Object.entries(result)) {
		if (name.toLowerCase() !== 'content-type') continue;
		const charset = charsetFromContentType(value);
		if (charset === undefined || charset === 'utf-8' || charset === 'utf8') continue;
		result[name] = value.replace(CHARSET_RE, '$1utf-8');
	}
	return result;
}

export function headersArrayToRecord(headers: HeaderEntry[]): Record<string, string> {
	const result: Record<string, string> = {};
	for (const header of headers) {
		if (!header.name) {
			throw new Error('Header sem nome recebido do CDP');
		}
		result[header.name] = header.value;
	}
	return result;
}

export function headersRecordToArray(headers: Record<string, string>): HeaderEntry[] {
	return Object.entries(headers).map(([name, value]) => {
		if (!name) {
			throw new Error('Header sem nome nao pode ser enviado ao CDP');
		}
		return { name, value };
	});
}

export function requestHeadersToRecord(
	headers: Record<string, string> | undefined,
): Record<string, string> {
	if (!headers) return {};
	return { ...headers };
}

export function getHeaderValue(headers: Record<string, string>, name: string): string | undefined {
	const normalizedName = name.toLowerCase();
	for (const [headerName, value] of Object.entries(headers)) {
		if (headerName.toLowerCase() === normalizedName) return value;
	}
	return undefined;
}

export function getMimeTypeFromHeaders(headers: HeaderEntry[] | Record<string, string>): string {
	const headerRecord = Array.isArray(headers) ? headersArrayToRecord(headers) : headers;
	const contentType = getHeaderValue(headerRecord, 'content-type');
	if (!contentType) {
		throw new Error('Header Content-Type ausente');
	}
	return contentType.split(';')[0].trim();
}

export function getOptionalMimeTypeFromHeaders(
	headers: HeaderEntry[] | Record<string, string>,
): string | undefined {
	const headerRecord = Array.isArray(headers) ? headersArrayToRecord(headers) : headers;
	const contentType = getHeaderValue(headerRecord, 'content-type');
	return contentType ? contentType.split(';')[0].trim() : undefined;
}
