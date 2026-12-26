// Monta os payloads que liberam uma request pausada pelo CDP Fetch. Funções
// puras: recebem o estado ORIGINAL (o que o Chrome tem em mãos) e o estado
// final desejado, e enviam só o que mudou.

import {
	encodeBody,
	type HeaderEntry,
	headersArrayToRecord,
	headersRecordToArray,
	toCdpResponsePhrase,
	withUtf8Charset,
} from '@/domain/http';
import { diffRequestSnapshots, diffResponseSnapshots } from '@/domain/modificationDiff';
import type { QueuedInterception, RequestSnapshot, ResponseSnapshot } from './interceptionPipeline';

export interface ReleaseCommand {
	method: 'Fetch.continueRequest' | 'Fetch.fulfillRequest';
	params: Record<string, unknown>;
}

// `Fetch.continueRequest` no Request stage, só com os campos alterados. O corpo
// é um campo binário do CDP: viaja em base64, enquanto snapshot, diff e UI
// continuam em texto.
export function buildRequestContinueParams(
	requestId: string,
	original: RequestSnapshot,
	modified: RequestSnapshot,
): Record<string, unknown> {
	const diff = diffRequestSnapshots(original, modified);
	return {
		requestId,
		...(diff?.url !== undefined ? { url: diff.url } : {}),
		...(diff?.method !== undefined ? { method: diff.method } : {}),
		...(diff?.headers !== undefined ? { headers: headersRecordToArray(diff.headers) } : {}),
		...(diff?.postData !== undefined ? { postData: encodeBody(diff.postData, 'text') } : {}),
	};
}

// Reconcilia o Record editado com a lista original: headers intocados mantêm
// posição e repetições (vários `Set-Cookie`); só entra ou sai o que mudou.
function mergeHeaderEntries(
	originalEntries: HeaderEntry[],
	modified: Record<string, string>,
): HeaderEntry[] {
	const original = headersArrayToRecord(originalEntries);
	const kept = originalEntries.filter(({ name }) => modified[name] === original[name]);
	const changed = headersRecordToArray(modified).filter(
		({ name, value }) => original[name] !== value,
	);
	return [...kept, ...changed];
}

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
		responseHeaders: original.headerEntries
			? mergeHeaderEntries(original.headerEntries, headers)
			: headersRecordToArray(headers),
		...(bodyChanged ? { body: encodeBody(modified.body ?? '', encoding) } : {}),
	};
}

// Comando que libera uma interceptação de Response stage com o estado final
// desejado (`modified`), qualquer que seja a origem: ações da chain, edição
// manual ou o encerramento da análise.
export function buildResponseReleaseCommand(
	requestId: string,
	original: ResponseSnapshot,
	modified: ResponseSnapshot,
): ReleaseCommand {
	if (!diffResponseSnapshots(original, modified)) {
		return { method: 'Fetch.continueRequest', params: { requestId } };
	}
	return {
		method: 'Fetch.fulfillRequest',
		params: buildResponseFulfillParams(requestId, original, modified),
	};
}

/** Request exibida (e editável) na UI para uma entrada da fila. */
export function pausedRequestOf(entry: QueuedInterception): RequestSnapshot {
	return { url: entry.url, method: entry.method, ...entry.request };
}

/** Libera uma entrada da fila como ela está, preservando o que a chain alterou. */
export function buildPendingReleaseCommand(entry: QueuedInterception): ReleaseCommand {
	const { requestId, original, response } = entry;
	if (original.response && response) {
		return buildResponseReleaseCommand(requestId, original.response, response);
	}
	return {
		method: 'Fetch.continueRequest',
		params: buildRequestContinueParams(requestId, original.request, pausedRequestOf(entry)),
	};
}
