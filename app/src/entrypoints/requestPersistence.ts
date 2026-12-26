import { indexedDBService } from '@/lib/indexedDB';
import { recorder } from '@/lib/session/recorder';
import type { InterceptedResponse } from '@/types';
import { applyPrivacyToInterceptedResponse, bgState, broadcastToUI } from './backgroundState';

// Background é a fonte de verdade da persistência. `persistRequest` grava
// no in-memory cache + IndexedDB e broadcasta `newRequest` para a UI; quando
// updates parciais chegam (ex.: duration assíncrono ou aprovação após dialog),
// `patchRequest` mescla, persiste e broadcasta `requestUpdated`. Não dependemos
// mais da UI estar montada para persistir — assim, navegar entre rotas durante
// interceptação não perde dado (era a causa raiz do "request interceptada some
// do histórico" e do issue #4).

export async function persistRequest(
	requestId: string,
	request: InterceptedResponse,
): Promise<void> {
	// Aplica redaction defensiva — todos os caminhos de captura passam por aqui
	// (handleRequestPaused, applyMockResponse, applyTransformResponse, approve).
	// In-place, idempotente — repetir é seguro porque [REDACTED] não casa as regex.
	applyPrivacyToInterceptedResponse(request);
	bgState.allRequests[requestId] = request;
	// IMPORTANTE: broadcast ANTES do await IDB. UI precisa de reatividade
	// instantânea — sessions store (que cresce com cada request) cria
	// contenção na conexão IDB compartilhada e atrasa o saveRequest. Sem
	// este reorder, requests aparecem em lote no Command Center.
	// Trade-off: extensão recarregada entre broadcast e save = request fica
	// só em memória (allRequests[id]) e não em IDB. Aceitável — recarga
	// durante debug é raro e o dado em memória já é mostrado ao usuário.
	broadcastToUI('newRequest', { requestId, request });
	try {
		await indexedDBService.saveRequest(requestId, request);
	} catch (err) {
		console.error(`Erro ao salvar requisição ${requestId} no IndexedDB:`, err);
	}
}

export async function patchRequest(
	requestId: string,
	updates: Partial<InterceptedResponse>,
): Promise<void> {
	const existing = bgState.allRequests[requestId];
	if (!existing) return;
	const merged = { ...existing, ...updates };
	bgState.allRequests[requestId] = merged;
	// Mesmo padrão de persistRequest: broadcast ANTES do await IDB pra
	// preservar reatividade no Command Center sob contenção do sessions store.
	broadcastToUI('requestUpdated', { requestId, updates });
	try {
		await indexedDBService.saveRequest(requestId, merged);
	} catch (err) {
		console.error(`Erro ao atualizar requisição ${requestId} no IndexedDB:`, err);
	}

	// Espelhar updates relevantes no snapshot da sessão ativa. Necessário porque
	// approve/modify de breakpoint chega DEPOIS do emitNetworkEventForSession —
	// sem este espelhamento, o Replay viewer mostraria forever-pending com body
	// original. Cobre também duration assíncrono (NetworkTimingTracker callback).
	// Roda detached do main flow (não bloqueia a resposta UI), e é idempotente.
	if (bgState.attachedTabId !== null) {
		const tabId = bgState.attachedTabId;
		(async () => {
			try {
				const session = await recorder.getActiveByTab(tabId);
				if (!session) return;
				await recorder.patchNetworkEventRequest(session.id, requestId, updates);
			} catch (err) {
				console.warn('[session] patchNetworkEventRequest falhou:', err);
			}
		})();
	}
}
