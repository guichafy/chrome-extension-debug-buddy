import { ensureContentScriptsInjected } from '@/lib/contentScriptInjection';
import { recorder } from '@/lib/session/recorder';
import { getRecordingDisabled } from '@/lib/session/recordingPreference';
import type { InterceptedResponse, Rule } from '@/types';
import {
	bgState,
	broadcastRecordingState,
	broadcastSessionMarker,
	getErrorMessage,
	isDebuggerDetachedError,
	pendingInterceptions,
	pendingTimingPatches,
	pendingTimingTimers,
	persistSessionMarker,
	requestStageEffects,
} from './backgroundState';
import { closeOffscreenDocument } from './offscreenTransform';
import { patchRequest } from './requestPersistence';

export interface DebugLifecycleHooks {
	debuggerEventListener: (
		debuggeeId: chrome.debugger.Debuggee,
		message: string,
		params: unknown,
	) => void;
	releasePending: (requestId: string) => Promise<void>;
	pendingUpdatesOnStop: (requestId: string) => Partial<InterceptedResponse>;
	resetTimingTracker: () => void;
	resetRecommendations: () => void;
	clearLiveSnapshot: (tabId: number) => void;
}

let lifecycleHooks: DebugLifecycleHooks | null = null;

export function configureDebugLifecycle(hooks: DebugLifecycleHooks): void {
	lifecycleHooks = hooks;
}

function requireHooks(): DebugLifecycleHooks {
	if (!lifecycleHooks) {
		throw new Error('debugLifecycle não configurado — chame configureDebugLifecycle antes de usar');
	}
	return lifecycleHooks;
}

// Auto-start de gravação acoplado à interceptação (Bug 1).
//
// Encapsulado em função própria para permitir `return` cedo em caso de falha
// parcial sem afetar o fluxo de `startDebugging` (que precisa retornar `true`
// mesmo quando a gravação não inicia). O `return` aqui sai apenas desta
// função, mantendo a interceptação ativa.
//
// No-fallback: se `Runtime.enable` ou `Log.enable` falham depois de
// `startSession` ter sucesso, fazemos rollback da sessão (stopSession) para
// não vazar uma sessão "fake-ativa" para a UI — sessão sem console/exceptions
// é silenciosamente quebrada e violaria a regra de no-fallbacks.
export async function tryAutoStartRecording(tabId: number): Promise<boolean> {
	const recordingDisabled = await getRecordingDisabled();
	if (recordingDisabled) return false;
	const tab = await chrome.tabs.get(tabId);
	const sessionId = await recorder.startSession({
		tabId,
		initialUrl: tab.url ?? '',
		userAgent: navigator.userAgent,
		viewportSize: { w: tab.width ?? 0, h: tab.height ?? 0 },
		// TODO(session): captura de canvas é decisão por-sessão e hoje
		// não há UI para isso após a remoção do dialog. Follow-up: trazer
		// opt-in via menu/settings se houver demanda.
		canvasCaptureEnabled: false,
	});
	// Habilita Runtime/Log para captura de console/exceptions. Falha aqui
	// significa debugger desanexado entre attach e enable — sessão recém-criada
	// não capturaria console nenhum, então fazemos rollback antes de seguir.
	try {
		await chrome.debugger.sendCommand({ tabId }, 'Runtime.enable');
		await chrome.debugger.sendCommand({ tabId }, 'Log.enable');
	} catch (enableErr) {
		console.warn('[session] Runtime/Log.enable falhou apos startSession; rollback:', enableErr);
		try {
			await recorder.stopSession(sessionId);
		} catch (rollbackErr) {
			console.warn('[session] rollback de stopSession falhou:', rollbackErr);
		}
		// Sai sem broadcast — UI nao vai mostrar "Gravando" indevidamente.
		return false;
	}
	// Sinaliza probe e rrweb separadamente — antes uma falha em probe abortava
	// rrweb e ainda retornava true, deixando a sessão sem detection sem trigger
	// do fallback passivo em startDebugging (review issue #1).
	let probeStarted = false;
	try {
		// Taps são instalados pelo probe incondicionalmente — ver C1.
		await chrome.tabs.sendMessage(tabId, {
			action: 'probeStartDetection',
			reason: 'initial',
		});
		probeStarted = true;
	} catch (err) {
		console.warn(
			'[session] probeStartDetection falhou em recording start (content script provavelmente nao injetado):',
			err,
		);
	}
	let rrwebStarted = false;
	try {
		await chrome.tabs.sendMessage(tabId, {
			action: '__rrweb_start',
			sessionId,
			recordCanvas: false,
			maskTextSelector: bgState.livePrivacyConfig?.rrwebMaskTextSelector,
			maskAllInputs: bgState.livePrivacyConfig?.rrwebMaskAllInputs,
		});
		rrwebStarted = true;
	} catch (err) {
		console.warn('[session] __rrweb_start falhou em recording start:', err);
	}
	// Se NADA iniciou (provavelmente content scripts ausentes), rollback da
	// sessão para nao travar UI em "Gravando" sem captura — e devolver false
	// faz startDebugging cair no fallback passivo (probeStartDetection sem
	// state taps), ainda dando ao usuário Live Insights via Page.frameNavigated.
	if (!probeStarted && !rrwebStarted) {
		try {
			await recorder.stopSession(sessionId);
		} catch (rollbackErr) {
			console.warn('[session] rollback de stopSession falhou:', rollbackErr);
		}
		return false;
	}
	broadcastRecordingState({ tabId, active: true, sessionId });
	return true;
}

// Start debugging
export async function startDebugging(specificTabId: number | null = null): Promise<boolean> {
	const hooks = requireHooks();

	// Um detach externo ainda pode estar encerrando a gravação anterior.
	if (bgState.externalDetachCleanup) await bgState.externalDetachCleanup;
	if (bgState.isDebugging) {
		await stopDebugging();
	}

	// Get rules from storage
	const result = (await chrome.storage.local.get(['rules'])) as { rules?: Rule[] };
	bgState.rules = result.rules || [];

	// Log the loaded rules (even if there are none)
	console.log(`Loaded ${bgState.rules.length} rules for interception`);

	// Use o tabId especificado ou tente encontrar uma aba ativa
	let tabId = specificTabId;

	if (!tabId) {
		try {
			// Primeiro, tentamos obter a aba ativa na janela atual
			const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
			if (tabs.length > 0 && tabs[0].id) {
				tabId = tabs[0].id;
			} else {
				// Se não encontrarmos, buscamos qualquer aba ativa
				const allTabs = await chrome.tabs.query({ active: true });
				if (allTabs.length > 0 && allTabs[0].id) {
					tabId = allTabs[0].id;
				} else {
					throw new Error('Nenhuma aba ativa encontrada');
				}
			}
		} catch (error) {
			console.error('Erro ao obter aba ativa:', error);
			throw new Error('Não foi possível determinar a aba para depuração');
		}
	}

	if (!tabId) {
		throw new Error('Não foi possível determinar a aba para depuração');
	}

	// Após falha persistente no auto-stop, conclui a gravação anterior antes
	// de anexar. Nunca mistura os eventos de duas análises na mesma sessão.
	const pendingStop = await getPendingRecordingStop(tabId);
	if (pendingStop) {
		const session = await recorder.getActiveByTab(tabId);
		if (session?.id === pendingStop.id) {
			await recorder.stopSession(session.id, pendingStop.endedAt);
		}
		await chrome.storage.local.remove(pendingStopKey(tabId));
		broadcastRecordingState({ tabId, active: false, sessionId: pendingStop.id });
	}

	console.log(`Tentando anexar à aba ${tabId}`);

	// Attach debugger to the tab
	let attached = false;
	try {
		await chrome.debugger.attach({ tabId }, '1.3');
		attached = true;
		console.log(`Debugger attached to tab ${tabId}`);

		// Reset do SessionMarker: nova sessão começa agora; "Página" zera até a
		// próxima Page.frameNavigated do main frame.
		bgState.sessionMarker = {
			sessionStartedAt: Date.now(),
			currentPageUrl: null,
			currentPageNavigatedAt: null,
		};
		await persistSessionMarker();
		broadcastSessionMarker();

		// Habilita Network primeiro para que o requestId seja compartilhado com Fetch
		// e a gente consiga casar timing real de início/fim com a requisição interceptada.
		await chrome.debugger.sendCommand({ tabId }, 'Network.enable');
		console.log('Network domain enabled for timing capture');

		// Habilita Page domain para receber Page.frameNavigated do main frame e
		// resetar a janela "Página atual" do NetworkMetricsBar a cada navegação.
		// Falha aqui não bloqueia a interceptação — a UI apenas vê tab "Página"
		// desabilitada (currentPageNavigatedAt continua null).
		try {
			await chrome.debugger.sendCommand({ tabId }, 'Page.enable');
			console.log('Page domain enabled for navigation tracking');
		} catch (error) {
			console.error('Erro ao habilitar Page domain:', error);
		}

		// Enable Fetch domain for request interception.
		// Dois stages são necessários:
		// - Request: permite aplicar mocks com latência *antes* de a request sair para a rede,
		//   fazendo o Chrome DevTools registrar o delay total na coluna "Time". Mocks sem
		//   latência e requests normais são continuadas imediatamente neste stage.
		// - Response: intercepta todas as respostas para captura, breakpoints e mocks sem latência.
		await chrome.debugger.sendCommand({ tabId }, 'Fetch.enable', {
			patterns: [
				{ urlPattern: '*', requestStage: 'Request' },
				{ urlPattern: '*', requestStage: 'Response' },
			],
		});
		console.log('Fetch domain enabled for request+response interception');

		// Set up event listeners for debugger events
		chrome.debugger.onEvent.addListener(hooks.debuggerEventListener);

		// Set global state
		bgState.isDebugging = true;
		bgState.attachedTabId = tabId;
		bgState.pendingResponses = {};
		// Phase 5/7: Maps de pendências dual-stage. Limpar aqui evita que entries
		// órfãs de uma sessão anterior contaminem a nova (ex.: usuário fez stop
		// com breakpoint pendente, reabriu — a UI continuaria mostrando aquela
		// pending mesmo que o CDP já tenha liberado a request no detach).
		pendingInterceptions.clear();
		requestStageEffects.clear();
		hooks.resetTimingTracker();
		hooks.resetRecommendations();
		// Live Insights: nova sessão = snapshot zerado. Detections/recomendações
		// passam a acumular por host até o próximo startDebugging.
		hooks.clearLiveSnapshot(tabId);

		// Garante que probe-main / probe-bridge / rrweb-recorder estão injetados
		// na tab. Necessário porque tabs criadas antes da extensão instalar/atualizar
		// não recebem auto-injection do manifest — sem isso, sendMessage abaixo
		// falha e a sessão de gravação nasce zumbi (sem rrweb events).
		// Não-fatal: se a tab está em URL proibida (chrome://) ou foi fechada,
		// logamos e seguimos — tryAutoStartRecording fará seu próprio rollback.
		try {
			await ensureContentScriptsInjected(tabId);
		} catch (err) {
			console.warn('[session] ensureContentScriptsInjected falhou:', err);
		}

		// --- Acoplamento gravação ↔ interceptação (Bug 1) ---
		// Default: ao iniciar interceptação, iniciamos uma sessão de gravação.
		// Usuário pode desligar via switch "Gravação" da SiteHeader, que persiste
		// `recordingDisabled=true` em chrome.storage.local.
		// Falhas aqui são logadas e ignoradas — a interceptação continua mesmo se
		// gravação não puder começar (ex.: storage corrompido, content script
		// ausente para probe/rrweb).
		let recordingStarted = false;
		try {
			recordingStarted = await tryAutoStartRecording(tabId);
		} catch (err) {
			// Não-fatal: interceptação continua mesmo se gravação falha (ex.: aba
			// sem permissão de probe). Erro é logado para depuração.
			console.warn('[session] auto-start de gravação falhou:', err);
		}

		// Modo passivo (Bug 4): se gravação NÃO auto-iniciou, ainda queremos
		// rodar smart detection per-URL para alimentar Live Insights com
		// contexto de fase e mostrar framework/libs ao usuário em tempo real.
		// Taps são instalados pelo probe incondicionalmente — ver C1.
		if (!recordingStarted) {
			try {
				await chrome.tabs.sendMessage(tabId, {
					action: 'probeStartDetection',
					reason: 'initial',
				});
			} catch (err) {
				const msg = String(err);
				if (
					!msg.includes('Could not establish connection') &&
					!msg.includes('The tab was closed') &&
					!msg.includes('No tab with id')
				) {
					console.warn('[session] probeStartDetection passivo falhou:', err);
				}
			}
		}

		console.log('Debugging started successfully');
		return true;
	} catch (error) {
		console.error('Error attaching debugger:', error);
		if (attached && tabId !== null) {
			try {
				await stopRecordingForTab(tabId);
			} catch (stopErr) {
				console.warn('[session] auto-stop após falha no start falhou:', stopErr);
			}
			try {
				await chrome.debugger.detach({ tabId });
			} catch (detachError) {
				if (!isDebuggerDetachedError(detachError)) {
					console.warn('Falha ao desanexar debugger após erro no start:', detachError);
				}
			}
			cleanupLocalSessionState();
		}
		throw error;
	}
}

// Fora do IndexedDB para sobreviver à falha do próprio banco e à reciclagem
// do worker. Nenhum evento ou conteúdo da sessão vai para storage.local.
export const pendingStopKey = (tabId: number) => `pendingRecordingStop:${tabId}`;

export async function getPendingRecordingStop(tabId: number) {
	const key = pendingStopKey(tabId);
	const value = (await chrome.storage.local.get([key]))[key];
	if (value === undefined) return null;
	if (
		!value ||
		typeof value !== 'object' ||
		!('id' in value) ||
		typeof value.id !== 'string' ||
		!('endedAt' in value) ||
		typeof value.endedAt !== 'number'
	) {
		throw new Error(`Invalid pending recording stop for tab ${tabId}`);
	}
	return { id: value.id, endedAt: value.endedAt };
}

// Desliga as fontes de eventos de uma gravação: console/exceções via CDP, rrweb e
// probe na página. Cada passo é independente — a aba pode ter fechado e o debugger
// pode ter sido desanexado por outro caminho.
export async function stopCaptureInTab(tabId: number): Promise<void> {
	try {
		await chrome.debugger.sendCommand({ tabId }, 'Runtime.disable');
		await chrome.debugger.sendCommand({ tabId }, 'Log.disable');
	} catch {
		// Debugger já desanexado.
	}
	for (const action of ['__rrweb_stop', 'probeIdle']) {
		try {
			await chrome.tabs.sendMessage(tabId, { action });
		} catch {
			// Aba já fechada.
		}
	}
}

// Encerra qualquer sessão de gravação ativa associada à tab. Usado tanto pelo
// stopDebugging (com debugger ainda anexado) quanto pelo detach externo.
// stopSession é idempotente; se a sessão já foi parada (usuário clicou
// "Parar Gravação" sozinho — fluxo legado), o segundo call no-op.
export async function stopRecordingForTab(tabId: number): Promise<void> {
	const activeSession = await recorder.getActiveByTab(tabId);
	if (!activeSession) return;
	await stopCaptureInTab(tabId);
	const endedAt = Date.now();
	try {
		await recorder.stopSession(activeSession.id, endedAt);
	} catch (error) {
		// O recorder mantém os eventos em cache se o commit falhar. Repetir o
		// stop idempotente na mesma fila preserva também os eventos sem flush.
		console.warn(`[session] Repetindo encerramento de ${activeSession.id}:`, error);
		try {
			await recorder.stopSession(activeSession.id, endedAt);
		} catch (retryError) {
			await chrome.storage.local.set({
				[pendingStopKey(tabId)]: { id: activeSession.id, endedAt },
			});
			throw retryError;
		}
	}
	broadcastRecordingState({ tabId, active: false, sessionId: activeSession.id });
}

// Reset puro do estado em memória da sessão. Não emite comandos CDP: pode ser
// chamado depois de um detach externo ou de uma falha no meio do stop.
export function cleanupLocalSessionState(): void {
	const hooks = requireHooks();
	chrome.debugger.onEvent.removeListener(hooks.debuggerEventListener);
	bgState.isDebugging = false;
	bgState.attachedTabId = null;
	bgState.pendingResponses = {};
	// Phase 5/7: limpa as filas dual-stage no detach. O loop de release do
	// stopDebugging já chamou `continueRequest` em cada entry; no detach
	// externo o próprio Chrome retoma as requests pausadas.
	pendingInterceptions.clear();
	requestStageEffects.clear();
	// Cancela timers pendentes — qualquer patchRequest após detach cairia em
	// allRequests undefined.
	for (const t of pendingTimingTimers.values()) clearTimeout(t);
	pendingTimingTimers.clear();
	pendingTimingPatches.clear();
	hooks.resetTimingTracker();
	bgState.allRequests = {};
}

// Stop debugging
export async function stopDebugging(): Promise<boolean> {
	const hooks = requireHooks();

	if (!bgState.isDebugging || bgState.attachedTabId === null) {
		if (bgState.externalDetachCleanup) await bgState.externalDetachCleanup;
		console.log('Not currently debugging');
		return true;
	}

	const tabId = bgState.attachedTabId;
	let stopError: unknown = null;

	try {
		// Continue any pending requests before disabling. Cobrimos os dois Maps:
		// `pendingResponses` (response-stage breakpoints legados + entradas
		// duplicadas da fila unificada) e `pendingInterceptions` (request-stage
		// breakpoints — não duplicados em `pendingResponses`). Union via Set evita
		// double-continue do mesmo requestId.
		const pendingRequestIds = new Set<string>([
			...Object.keys(bgState.pendingResponses),
			...pendingInterceptions.keys(),
		]);
		for (const requestId of pendingRequestIds) {
			try {
				await hooks.releasePending(requestId);
				console.log(`Continued pending request ${requestId} before stopping`);
			} catch (error) {
				if (isDebuggerDetachedError(error)) {
					console.log(`Request ${requestId} já não estava pausada (debugger detached)`);
				} else {
					console.error(`Error continuing request ${requestId}:`, error);
				}
			}
			// A UI precisa parar de mostrar a request como pendente antes de
			// `cleanupLocalSessionState` zerar `allRequests`.
			try {
				await patchRequest(requestId, hooks.pendingUpdatesOnStop(requestId));
			} catch (patchError) {
				console.warn(
					`[interception] falha ao marcar ${requestId} como não pendente no stop:`,
					patchError,
				);
			}
		}

		// Disable Fetch domain
		await chrome.debugger.sendCommand({ tabId }, 'Fetch.disable');
		console.log('Fetch domain disabled');

		// Disable Page domain (não bloqueia se já estava desabilitado).
		try {
			await chrome.debugger.sendCommand({ tabId }, 'Page.disable');
		} catch (error) {
			if (!isDebuggerDetachedError(error)) {
				console.error('Erro ao desabilitar Page domain:', error);
			}
		}

		// Disable network tracking
		await chrome.debugger.sendCommand({ tabId }, 'Network.disable');
		console.log('Network tracking disabled');
	} catch (error) {
		if (isDebuggerDetachedError(error)) {
			console.log('Debugger já estava desanexado ao parar:', getErrorMessage(error));
		} else {
			stopError = error;
			console.error('Error stopping debugging:', error);
		}
	} finally {
		// --- Acoplamento gravação ↔ interceptação (Bug 1) ---
		// Encerra qualquer sessão ativa associada à tab antes de detacharmos,
		// mesmo quando um comando CDP falhou no try acima.
		try {
			await stopRecordingForTab(tabId);
		} catch (err) {
			if (stopError === null) stopError = err;
			console.error('[session] auto-stop de gravação falhou:', err);
		}

		// Fecha o offscreen document de Transform avançado (quando aberto) para
		// não manter página oculta ativa fora de uma sessão de depuração.
		try {
			await closeOffscreenDocument({ force: true });
		} catch (err) {
			console.warn('[offscreen] falha ao fechar documento ao encerrar depuração:', err);
		}

		// Marca flags antes do detach para que o onDetach disparado pelo nosso
		// próprio detach não dispare o cleanup externo em duplicidade.
		bgState.isDebugging = false;
		bgState.attachedTabId = null;

		try {
			await chrome.debugger.detach({ tabId });
			console.log(`Debugger detached from tab ${tabId}`);
		} catch (error) {
			if (isDebuggerDetachedError(error)) {
				console.log('Debugger já estava desanexado:', getErrorMessage(error));
			} else {
				if (stopError === null) stopError = error;
				console.error('Error detaching debugger:', error);
			}
		}

		cleanupLocalSessionState();
	}

	if (stopError !== null) throw stopError;
	console.log('Debugging stopped successfully');
	return true;
}

// Handler para `chrome.debugger.onDetach`: detach externo (usuário fechou a aba,
// cancelou a infobar, crash) não passa pelo stopDebugging — encerramos gravação,
// fechamos o offscreen document e limpamos o estado local para evitar vazamentos.
export function handleExternalDebuggerDetach(
	debuggeeId: chrome.debugger.Debuggee,
	reason: string,
): void {
	const tabId = bgState.attachedTabId;
	if (tabId === null || debuggeeId.tabId !== tabId) return;
	const hooks = requireHooks();
	console.log(`Debugger detached: ${reason}`);
	bgState.isDebugging = false;
	bgState.attachedTabId = null;
	const cleanup = (async () => {
		for (const requestId of new Set([
			...Object.keys(bgState.pendingResponses),
			...pendingInterceptions.keys(),
		])) {
			await patchRequest(requestId, hooks.pendingUpdatesOnStop(requestId));
		}
		try {
			await stopRecordingForTab(tabId);
		} catch (err) {
			console.warn('[session] auto-stop de gravação após detach falhou:', err);
		}
		try {
			await closeOffscreenDocument({ force: true });
		} catch (err) {
			console.warn('[offscreen] falha ao fechar documento após detach externo:', err);
		}
		cleanupLocalSessionState();
	})();
	bgState.externalDetachCleanup = cleanup;
	void cleanup.finally(() => {
		if (bgState.externalDetachCleanup === cleanup) bgState.externalDetachCleanup = null;
	});
}
