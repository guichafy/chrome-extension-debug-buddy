import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MessageResponse } from '@/types/messages';
import type { InterceptedResponse } from '@/types/intercepted';
import { indexedDBService } from '@/lib/indexedDB';
import type { Filter } from '@/types/filters';
import { buildFilterGroups, matchesFilterGroups } from '@/lib/filterMatching';

type RequestChange =
	| { action: 'newRequest'; requestId: string; request: InterceptedResponse }
	| { action: 'requestUpdated'; requestId: string; updates: Partial<InterceptedResponse> };

type HistoryError = {
	operation: 'readHistory' | 'readDetails' | 'clearHistory';
	error?: string;
};

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function applyChanges(previous: Record<string, InterceptedResponse>, changes: RequestChange[]) {
	let next = previous;
	for (const item of changes) {
		if (item.action === 'newRequest') {
			if (next === previous) next = { ...previous };
			next[item.requestId] = item.request;
		} else {
			const existing = next[item.requestId];
			if (!existing) continue;
			if (next === previous) next = { ...previous };
			next[item.requestId] = { ...existing, ...item.updates };
		}
	}
	return next;
}

const UPDATE_WINDOW_MS = 50;

// Hook puramente reativo: o background é a fonte de verdade da persistência
// (`background.ts` grava no IndexedDB ao receber Fetch.requestPaused, mock,
// aprovação ou duration update). Aqui apenas:
//  1. Lemos o snapshot inicial do IndexedDB ao montar.
//  2. Escutamos `newRequest` / `requestUpdated` para atualizar o state em tempo
//     real enquanto a hook está montada — sem gravar no DB de novo.
// Assim, navegar entre rotas durante interceptação não perde dados (a hook
// pode estar desmontada quando o evento chega; o IndexedDB já registrou).

export function useAllRequests() {
	const [allRequests, setAllRequests] = useState<Record<string, InterceptedResponse>>({});
	const [currentRequestId, setCurrentRequestId] = useState<string | null>(null);
	const [currentRequest, setCurrentRequest] = useState<InterceptedResponse | null>(null);
	const [loading, setLoading] = useState(true);
	const [filters, setFilters] = useState<Filter[]>([]);
	const [dbInitialized, setDbInitialized] = useState(false);
	const [historyError, setHistoryError] = useState<HistoryError | null>(null);
	const initialization = useRef<Promise<boolean> | null>(null);
	const activeRead = useRef<RequestChange[] | null>(null);
	const activeClear = useRef<RequestChange[] | null>(null);
	const detailVersion = useRef(0);
	const pendingChanges = useRef<RequestChange[]>([]);
	const updateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	const cancelPendingChanges = useCallback(() => {
		if (updateTimer.current !== null) clearTimeout(updateTimer.current);
		updateTimer.current = null;
		pendingChanges.current = [];
	}, []);

	const enqueueChange = useCallback((change: RequestChange) => {
		activeRead.current?.push(change);
		activeClear.current?.push(change);
		pendingChanges.current.push(change);
		// Janela fixa desde a primeira mensagem: tráfego contínuo não adia o commit.
		// Copiamos o histórico uma vez por lote, evitando refazer tabela/métricas
		// para cada patch de timing de requests alheias ao inspector selecionado.
		if (updateTimer.current !== null) return;
		updateTimer.current = setTimeout(() => {
			updateTimer.current = null;
			const changes = pendingChanges.current;
			pendingChanges.current = [];
			setAllRequests((previous) => applyChanges(previous, changes));
		}, UPDATE_WINDOW_MS);
	}, []);

	const reloadFromDB = useCallback(async () => {
		// A lista também identifica a leitura vigente. Um novo resync ou uma
		// limpeza confirmada invalida a anterior, inclusive em caso de erro.
		const changes = [...(activeRead.current ?? pendingChanges.current)];
		activeRead.current = changes;
		setLoading(true);
		try {
			if (!initialization.current) {
				initialization.current = indexedDBService.init().catch((error) => {
					initialization.current = null;
					throw error;
				});
			}
			await initialization.current;
			if (activeRead.current !== changes) return;
			setDbInitialized(true);
			const dbRequests = await indexedDBService.getAllRequests();
			if (activeRead.current !== changes) return;
			cancelPendingChanges();
			setAllRequests(applyChanges(dbRequests, changes));
			setHistoryError((old) => (old?.operation === 'readHistory' ? null : old));
		} catch (err) {
			if (activeRead.current === changes) {
				setHistoryError({ operation: 'readHistory', error: errorMessage(err) });
			}
		} finally {
			if (activeRead.current === changes) {
				activeRead.current = null;
				setLoading(false);
			}
		}
	}, [cancelPendingChanges]);

	const getRequestDetails = useCallback(
		async (requestId: string) => {
			const version = ++detailVersion.current;
			try {
				const request = allRequests[requestId] ?? (await indexedDBService.getRequest(requestId));
				if (detailVersion.current === version) {
					setHistoryError((old) => (old?.operation === 'readDetails' ? null : old));
					if (request) {
						setCurrentRequestId(requestId);
						setCurrentRequest(request);
					}
				}
				return request;
			} catch (err) {
				if (detailVersion.current === version) {
					setHistoryError({ operation: 'readDetails', error: errorMessage(err) });
				}
				throw err;
			}
		},
		[allRequests],
	);

	const clearCurrentRequest = useCallback(() => {
		detailVersion.current++;
		setCurrentRequestId(null);
		setCurrentRequest(null);
	}, []);

	const clearAllRequests = useCallback(async () => {
		const changes: RequestChange[] = [];
		activeClear.current = changes;
		try {
			const reply: MessageResponse | undefined = await chrome.runtime.sendMessage({
				action: 'clearAllRequests',
			});
			if (activeClear.current !== changes) return false;
			if (reply?.success !== true) {
				setHistoryError({ operation: 'clearHistory', error: reply?.error });
				return false;
			}
			activeRead.current = null;
			setLoading(false);
			cancelPendingChanges();
			setAllRequests(applyChanges({}, changes));
			clearCurrentRequest();
			setHistoryError(null);
			return true;
		} catch (err) {
			if (activeClear.current === changes) {
				setHistoryError({ operation: 'clearHistory', error: errorMessage(err) });
			}
			return false;
		} finally {
			if (activeClear.current === changes) activeClear.current = null;
		}
	}, [clearCurrentRequest, cancelPendingChanges]);

	const filteredRequests = useMemo(() => {
		if (filters.length === 0) return allRequests;
		const groups = buildFilterGroups(filters);
		const filtered: Record<string, InterceptedResponse> = {};
		for (const [id, request] of Object.entries(allRequests)) {
			if (request && matchesFilterGroups(request, groups)) filtered[id] = request;
		}
		return filtered;
	}, [allRequests, filters]);

	useEffect(() => {
		reloadFromDB();

		const messageListener = (message: any) => {
			if (message.action === 'newRequest' && message.requestId && message.request) {
				enqueueChange(message);
			} else if (message.action === 'requestUpdated' && message.requestId && message.updates) {
				enqueueChange(message);
			}
		};
		chrome.runtime.onMessage.addListener(messageListener);

		// Safety-net: re-fetch quando a tab volta a ser visible. Cobre o gap em que
		// service worker reciclou e perdeu broadcasts. Substitui o polling de 10s
		// (redundante com message listeners + custoso em IDB scan).
		const handleVisibility = () => {
			if (document.visibilityState === 'visible') {
				reloadFromDB();
			}
		};
		document.addEventListener('visibilitychange', handleVisibility);

		return () => {
			activeRead.current = null;
			activeClear.current = null;
			detailVersion.current++;
			cancelPendingChanges();
			chrome.runtime.onMessage.removeListener(messageListener);
			document.removeEventListener('visibilitychange', handleVisibility);
		};
	}, [reloadFromDB, enqueueChange, cancelPendingChanges]);

	return {
		allRequests,
		filteredRequests,
		currentRequestId,
		currentRequest,
		loading,
		historyError,
		dismissHistoryError: () => setHistoryError(null),
		loadAllRequests: reloadFromDB,
		getRequestDetails,
		clearCurrentRequest,
		clearAllRequests,
		filters,
		setFilters,
		dbInitialized,
	};
}
