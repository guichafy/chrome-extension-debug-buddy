// Monta os payloads que liberam uma request pausada pelo CDP Fetch. Funções
// puras: recebem o estado ORIGINAL (o que o Chrome tem em mãos) e o estado
// final desejado, e enviam só o que mudou.

import {
	encodeBody,
	headersRecordToArray,
	toCdpResponsePhrase,
	withUtf8Charset,
} from '@/domain/http';
import type { ResponseSnapshot } from './interceptionPipeline';

// `Fetch.fulfillRequest` no Response stage. Quando o corpo não mudou, `body` é
// omitido e o Chrome reaproveita os bytes originais — reenviar uma string
// decodificada poderia alterar encoding, BOM ou conteúdo binário.
export function buildResponseFulfillParams(
	requestId: string,
	original: ResponseSnapshot,
	modified: ResponseSnapshot,
): Record<string, unknown> {
	// Corpo ausente na captura e vazio na edição são o mesmo "sem corpo".
	const bodyChanged = (original.body ?? '') !== (modified.body ?? '');
	const encoding = modified.bodyEncoding ?? 'text';
	const headers =
		bodyChanged && encoding === 'text' ? withUtf8Charset(modified.headers) : modified.headers;
	return {
		requestId,
		responseCode: modified.status,
		responsePhrase: toCdpResponsePhrase(modified.statusPhrase),
		responseHeaders: headersRecordToArray(headers),
		...(bodyChanged ? { body: encodeBody(modified.body ?? '', encoding) } : {}),
	};
}
