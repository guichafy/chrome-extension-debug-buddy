import type { InterceptedResponse } from '@/types/intercepted';
import { tryCoalesceConsole } from './coalesce';
import { pageDetectionsHaveSameTechs, newPhaseId } from './fingerprint';
import { getPrivacyConfig, toRedactionApplied } from './privacy/config';
import { applyBodyPolicy } from './sessionNetworkAdapter';
import { estimateEventBytes, estimateRrwebBytes } from './sizeEstimate';
import { sessionStore } from './storage';
import type {
	DetectionPhase,
	PageDetection,
	Recommendation,
	RedactionConfig,
	RrwebEvent,
	Session,
	SessionEvent,
	SessionMetadata,
} from './types';

interface StartArgs extends SessionMetadata {
	tabId: number;
}

function newSessionId(): string {
	return `sess_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function makePhase(detection: PageDetection): DetectionPhase {
	return {
		id: newPhaseId(),
		startTimestamp: detection.timestamp,
		endTimestamp: detection.timestamp,
		fingerprint: detection.fingerprint,
		pages: [detection],
	};
}

function makeDetectionEvent(timestamp: number, phaseId: string): SessionEvent {
	return { type: 'detection', timestamp, phaseId };
}

const DEFAULT_SIZE_LIMIT_BYTES = 50 * 1024 * 1024; // 50 MB
const DEFAULT_DURATION_LIMIT_MS = 10 * 60 * 1000; // 10 min

let sizeLimitBytes = DEFAULT_SIZE_LIMIT_BYTES;
let durationLimitMs = DEFAULT_DURATION_LIMIT_MS;

interface SessionRuntime {
	bytes: number;
	startedAt: number;
	navigationCount: number;
}
const runtime = new Map<string, SessionRuntime>();

/**
 * Cadeia de promises por sessionId para serializar mutations.
 *
 * Necessário porque `chrome.runtime.onMessage` callbacks rodam concorrentes em
 * service workers MV3 — `addPage`/`addEvent`/`addRrwebEvents` fazem
 * `get → mutate → put` async. Sem ordenação, o último
 * `put` sobrescreve writes intermediários (last-write-wins).
 *
 * `serializeBySessionId` enfileira `fn` no `.then()` da promise anterior dessa
 * sessão. Erros são contidos para que uma falha não envenene as próximas.
 * Memory: cleanup quando a entrada atual ainda for a última no mapa.
 */
const mutationChain = new Map<string, Promise<void>>();

function serializeBySessionId<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
	const previous = mutationChain.get(sessionId) ?? Promise.resolve();
	const next = previous.catch(() => undefined).then(fn);
	// Para o slot do mapa usamos a versão never-rejecting — uma falha em fn
	// não deve impedir o próximo call de avançar.
	const slotEntry: Promise<void> = next.then(
		() => undefined,
		() => undefined,
	);
	mutationChain.set(sessionId, slotEntry);
	// Cleanup: quando essa entrada terminar, se ninguém enfileirou depois, libera.
	void slotEntry.then(() => {
		if (mutationChain.get(sessionId) === slotEntry) {
			mutationChain.delete(sessionId);
		}
	});
	return next;
}

/**
 * Cache in-memory por sessionId pra evitar `sessionStore.get` em cada add*.
 * Sessões grandes (eventos acumulados) custam ~500KB de JSON.parse por get.
 * Cache é populado no primeiro get e mantido até `stopSession` ou flush final.
 *
 * O debounce agrupa puts, com checkpoint máximo de 1s sob tráfego contínuo.
 * Cada put ainda grava a sessão inteira; os budgets integrados medem essa amplificação.
 */
const sessionCache = new Map<string, Session>();

const FLUSH_DEBOUNCE_MS = 200;
const FLUSH_MAX_WAIT_MS = 1000;
const pendingFlushes = new Map<string, ReturnType<typeof setTimeout>>();
const checkpointTimers = new Map<string, ReturnType<typeof setTimeout>>();

function cancelScheduledFlush(sessionId: string): void {
	const debounce = pendingFlushes.get(sessionId);
	if (debounce !== undefined) clearTimeout(debounce);
	pendingFlushes.delete(sessionId);
	const checkpoint = checkpointTimers.get(sessionId);
	if (checkpoint !== undefined) clearTimeout(checkpoint);
	checkpointTimers.delete(sessionId);
}

function scheduleFlush(sessionId: string): void {
	const existing = pendingFlushes.get(sessionId);
	if (existing !== undefined) clearTimeout(existing);
	const flush = () => {
		cancelScheduledFlush(sessionId);
		// A mesma fila das mutações impede que um checkpoint antigo sobrescreva
		// o flush final. Não há writes concorrentes para a mesma sessão.
		void serializeBySessionId(sessionId, () => flushSession(sessionId)).catch((error) => {
			console.error(`[session] flush put falhou para ${sessionId}:`, error);
		});
	};
	pendingFlushes.set(sessionId, setTimeout(flush, FLUSH_DEBOUNCE_MS));
	if (!checkpointTimers.has(sessionId)) {
		checkpointTimers.set(sessionId, setTimeout(flush, FLUSH_MAX_WAIT_MS));
	}
}

async function flushSession(sessionId: string): Promise<void> {
	const cached = sessionCache.get(sessionId);
	if (!cached) return;
	await sessionStore.put(cached);
}

async function flushAndForget(sessionId: string): Promise<void> {
	cancelScheduledFlush(sessionId);
	await flushSession(sessionId);
}

async function getCachedOrLoad(sessionId: string): Promise<Session | null> {
	const cached = sessionCache.get(sessionId);
	if (cached) return cached;
	const fresh = await sessionStore.get(sessionId);
	if (fresh) sessionCache.set(sessionId, fresh);
	return fresh;
}

function getOrInitRuntime(sessionId: string, session: Session): SessionRuntime {
	let r = runtime.get(sessionId);
	if (!r) {
		// Reconstruir após service worker recycle
		r = {
			bytes: JSON.stringify(session).length,
			startedAt: session.startedAt,
			navigationCount: session.events.filter((e) => e.type === 'route').length,
		};
		runtime.set(sessionId, r);
	}
	return r;
}

// Procura sessão ativa para `tabId` priorizando cache in-memory antes do IDB.
// Eventos in-flight podem estar mutados no cache mas ainda não flushed (debounce
// de 200ms) — `sessionStore.findActiveByTab` leria stale. Compartilhado entre
// `startSession` (defesa contra dupla-criação) e `getActiveByTab` (read path).
function findCachedActiveByTab(tabId: number): Session | null {
	for (const session of sessionCache.values()) {
		if (session.tabId === tabId && session.endedAt === null) return session;
	}
	return null;
}

async function autoStop(
	session: Session,
	reason: 'size' | 'time',
	r: SessionRuntime,
): Promise<void> {
	const previousTelemetry = session.telemetry;
	session.endedAt = Date.now();
	session.telemetry = {
		hitHardLimit: true,
		hardLimitReason: reason,
		endedSizeBytes: r.bytes,
		endedDurationMs: session.endedAt - r.startedAt,
		navigationCount: r.navigationCount,
	};
	// Hard limit hit é a última oportunidade de persistir — força flush sincrono
	// e descarta cache pra que próximos reads não vejam estado pós-encerramento.
	// `session` é o mesmo objeto referenciado pelo cache (getCachedOrLoad retorna
	// a mesma referência), então flushAndForget já persiste todas as mutações
	// acima. Não precisamos de put redundante.
	try {
		await flushAndForget(session.id);
	} catch (error) {
		// O encerramento só se torna definitivo depois do commit. Mantém todos
		// os eventos no cache para permitir nova tentativa explícita de stop.
		session.endedAt = null;
		session.telemetry = previousTelemetry;
		throw error;
	}
	sessionCache.delete(session.id);
	runtime.delete(session.id);
}

export const recorder = {
	async startSession(args: StartArgs): Promise<string> {
		// O resumo guarda chaves de header e contagens, nunca os padrões escritos pela
		// pessoa: ele viaja no arquivo exportado.
		const redaction = toRedactionApplied(await getPrivacyConfig());
		// Defesa em profundidade: também checa cache in-memory antes do IDB.
		// Cobre janela em que sessão recém-criada ainda não foi flushed mas já
		// existe (raro, gated por click do usuário, mas evita race em paths
		// programáticos como auto-start ao iniciar interceptação).
		const cached = findCachedActiveByTab(args.tabId);
		if (cached) {
			throw new Error(`Já existe session ativa para tab ${args.tabId} (${cached.id})`);
		}
		const existing = await sessionStore.findActiveByTab(args.tabId);
		if (existing) {
			throw new Error(`Já existe session ativa para tab ${args.tabId} (${existing.id})`);
		}
		const id = newSessionId();
		const startedAt = Date.now();
		// Bootstrap DetectionPhase: garante que `currentPhaseId(session)` nunca
		// lança e que eventos (console/error/network) capturados antes do primeiro
		// `pageDetected` real são preservados. addPage substitui esta fase in-place
		// na primeira detection real (kind === 'bootstrap' branch).
		const bootstrap: DetectionPhase = {
			id: `bootstrap-${id}`,
			startTimestamp: startedAt,
			endTimestamp: startedAt,
			// Fingerprint de metadata vazio temporário — será sobrescrito pela primeira
			// detection real. Não é fallback porque é substituído sincronamente
			// quando a probe envia o pageDetected.
			fingerprint: {
				detectedAt: startedAt,
				isProductionBuild: false,
			},
			pages: [],
			kind: 'bootstrap',
		};
		const session: Session = {
			id,
			schemaVersion: 1,
			startedAt,
			endedAt: null,
			origin: 'recorded',
			tabId: args.tabId,
			metadata: {
				initialUrl: args.initialUrl,
				userAgent: args.userAgent,
				viewportSize: args.viewportSize,
				canvasCaptureEnabled: args.canvasCaptureEnabled,
			},
			detectionPhases: [bootstrap],
			events: [],
			captureRedaction: [redaction],
		};
		await sessionStore.put(session);
		sessionCache.set(session.id, session);
		return session.id;
	},

	stopSession(id: string, endedAt = Date.now()): Promise<void> {
		return serializeBySessionId(id, async () => {
			// Cancela qualquer flush pendente — vamos consolidar em put síncrono final.
			cancelScheduledFlush(id);
			const s = await getCachedOrLoad(id);
			if (!s) throw new Error(`Session ${id} não encontrada`);
			// Idempotente por design: background pode chamar stopSession em tab close
			// sem precisar saber se a sessão já foi encerrada antes (ex: usuário ja
			// clicou em "Parar gravação"). Não-encontrada continua erro.
			if (s.endedAt !== null) return;
			s.endedAt = endedAt;
			// Put síncrono final é a última oportunidade de persistir — cache descartado
			// depois pra próximos reads sempre lerem do IDB (evita stale).
			try {
				await sessionStore.put(s);
			} catch (error) {
				s.endedAt = null;
				throw error;
			}
			runtime.delete(id);
			sessionCache.delete(id);
		});
	},

	/** Registra que a redação mudou no meio da gravação. */
	addRedactionChange(sessionId: string, config: RedactionConfig): Promise<void> {
		return serializeBySessionId(sessionId, async () => {
			const s = await getCachedOrLoad(sessionId);
			// Sem o registro inicial (sessão iniciada por versão anterior), acrescentar
			// só a mudança faria parecer que ela valeu desde o começo.
			if (!s || s.endedAt !== null || !s.captureRedaction) return;
			s.captureRedaction.push(toRedactionApplied(config));
			scheduleFlush(sessionId);
		});
	},

	/**
	 * Exclui a sessão, mesmo em gravação. Passa pela fila de mutações e descarta o
	 * cache e os flushes agendados: sem isso, o próximo flush gravaria de volta a
	 * sessão excluída. Eventos posteriores são recusados como sessão inexistente.
	 */
	deleteSession(id: string): Promise<void> {
		return serializeBySessionId(id, async () => {
			await sessionStore.delete(id);
			cancelScheduledFlush(id);
			sessionCache.delete(id);
			runtime.delete(id);
		});
	},

	addPage(sessionId: string, detection: PageDetection): Promise<void> {
		return serializeBySessionId(sessionId, async () => {
			const s = await getCachedOrLoad(sessionId);
			if (!s) throw new Error(`Session ${sessionId} não encontrada`);
			if (s.endedAt !== null) throw new Error(`Session ${sessionId} já encerrada`);
			const last = s.detectionPhases[s.detectionPhases.length - 1];

			// Promoção da bootstrap phase: a primeira detection real preenche o
			// fingerprint/pages e marca kind='detected'. Mantemos o phase.id para
			// preservar o vínculo com eventos já indexados (eventos pré-detection
			// que entraram via currentPhaseId apontam para `bootstrap-${sessionId}`).
			if (last && last.kind === 'bootstrap') {
				last.kind = 'detected';
				last.fingerprint = detection.fingerprint;
				last.pages.push(detection);
				last.endTimestamp = detection.timestamp;
				s.events.push(makeDetectionEvent(detection.timestamp, last.id));
				scheduleFlush(sessionId);
				return;
			}

			// Mutação in-place segura: serializeBySessionId garante que apenas uma
			// mutation por sessão roda por vez (get → mutate → put atômico do ponto
			// de vista do recorder).
			if (last && pageDetectionsHaveSameTechs(last.pages[last.pages.length - 1], detection)) {
				last.pages.push(detection);
				last.endTimestamp = detection.timestamp;
			} else {
				const phase = makePhase(detection);
				phase.kind = 'detected';
				s.detectionPhases.push(phase);
				s.events.push(makeDetectionEvent(detection.timestamp, phase.id));
			}
			scheduleFlush(sessionId);
		});
	},

	addEvent(sessionId: string, event: SessionEvent): Promise<void> {
		return serializeBySessionId(sessionId, async () => {
			const s = await getCachedOrLoad(sessionId);
			if (!s) throw new Error(`Session ${sessionId} não encontrada`);
			if (s.endedAt !== null) throw new Error(`Session ${sessionId} já encerrada`);

			const r = getOrInitRuntime(sessionId, s);

			// Coalesce console idênticos consecutivos
			if (event.type === 'console') {
				const last = s.events[s.events.length - 1];
				if (last) {
					const result = tryCoalesceConsole(last, event);
					if (result.coalesced) {
						s.events[s.events.length - 1] = result.event;
						// Não cresce bytes (coalesce só atualiza count na entrada existente)
						scheduleFlush(sessionId);
						return;
					}
				}
			}

			s.events.push(event);
			if (event.type === 'route') r.navigationCount++;
			r.bytes += estimateEventBytes(event);

			// Hard limit checks (ordem: size primeiro porque é o mais comum)
			if (r.bytes >= sizeLimitBytes) {
				await autoStop(s, 'size', r);
				return;
			}
			const duration = Date.now() - r.startedAt;
			if (duration >= durationLimitMs) {
				await autoStop(s, 'time', r);
				return;
			}

			scheduleFlush(sessionId);
		});
	},

	/**
	 * Atualiza o snapshot `request: InterceptedResponse` de um evento network
	 * já persistido — necessário porque approve/modify de breakpoint roda DEPOIS
	 * que o evento foi emitido para a sessão. Sem isso, o Replay viewer mostra
	 * o estado pré-aprovação (isWaiting=true, body original).
	 *
	 * Encontra evento por requestId. Idempotente — se nenhum evento casar (ex:
	 * patch chegou após session encerrada e nova começou), no-op silencioso.
	 */
	patchNetworkEventRequest(
		sessionId: string,
		requestId: string,
		updates: Partial<InterceptedResponse>,
	): Promise<void> {
		return serializeBySessionId(sessionId, async () => {
			const s = await getCachedOrLoad(sessionId);
			if (!s) return; // sessão removida — no-op
			let mutated = false;
			for (const ev of s.events) {
				if (ev.type !== 'network') continue;
				if (ev.requestId !== requestId) continue;
				if (!ev.request) continue;
				// Aplica policy de body no merge: bodies textuais pequenos sobrevivem
				// (drawer de Replay renderiza), grandes/binários são descartados com
				// bodyUnavailableReason. Sem strip cego — Phase 7 introduziu inspeção
				// completa no replay.
				const merged = applyBodyPolicy({ ...ev.request, ...updates });
				ev.request = merged;
				// Espelhar campos top-level que dependem de updates
				if (updates.duration !== undefined) ev.durationMs = updates.duration;
				if (updates.status !== undefined) ev.status = updates.status;
				mutated = true;
			}
			if (mutated) scheduleFlush(sessionId);
		});
	},

	addRrwebEvents(sessionId: string, events: RrwebEvent[]): Promise<void> {
		if (events.length === 0) return Promise.resolve();
		return serializeBySessionId(sessionId, async () => {
			const s = await getCachedOrLoad(sessionId);
			if (!s) throw new Error(`Session ${sessionId} não encontrada`);
			if (s.endedAt !== null) throw new Error(`Session ${sessionId} já encerrada`);

			const r = getOrInitRuntime(sessionId, s);

			if (!s.rrwebEvents) s.rrwebEvents = [];
			s.rrwebEvents.push(...events);
			r.bytes += estimateRrwebBytes(events);

			// Hard limit — mesma lógica de addEvent (size primeiro, depois time).
			if (r.bytes >= sizeLimitBytes) {
				await autoStop(s, 'size', r);
				return;
			}
			const duration = Date.now() - r.startedAt;
			if (duration >= durationLimitMs) {
				await autoStop(s, 'time', r);
				return;
			}

			scheduleFlush(sessionId);
		});
	},

	addRecommendation(sessionId: string, rec: Recommendation): Promise<void> {
		return serializeBySessionId(sessionId, async () => {
			const s = await getCachedOrLoad(sessionId);
			if (!s) throw new Error(`Session ${sessionId} não encontrada`);
			if (s.endedAt !== null) throw new Error(`Session ${sessionId} já encerrada`);
			if (!s.recommendations) s.recommendations = [];
			s.recommendations.push(rec);
			scheduleFlush(sessionId);
		});
	},

	_resetEnginesForTests(): void {
		sessionCache.clear();
		runtime.clear();
		mutationChain.clear();
		for (const id of pendingFlushes.keys()) cancelScheduledFlush(id);
		for (const id of checkpointTimers.keys()) cancelScheduledFlush(id);
	},

	async _flushForTests(sessionId: string): Promise<void> {
		await flushAndForget(sessionId);
	},

	async getActiveByTab(tabId: number): Promise<Session | null> {
		// Prioriza cache (live reference, não snapshot — consumers não devem mutar).
		// Cache cobre janela 200ms entre mutate e flush; IDB é fallback pós-restart.
		const cached = findCachedActiveByTab(tabId);
		if (cached) return cached;
		return sessionStore.findActiveByTab(tabId);
	},

	getRuntimeStatus(session: Session): { sizeBytes: number; durationMs: number } {
		const r = getOrInitRuntime(session.id, session);
		return {
			sizeBytes: r.bytes,
			durationMs: Date.now() - r.startedAt,
		};
	},

	_setLimitsForTests(limits: { sizeBytes: number; durationMs: number }): void {
		sizeLimitBytes = limits.sizeBytes;
		durationLimitMs = limits.durationMs;
	},

	_resetLimitsForTests(): void {
		sizeLimitBytes = DEFAULT_SIZE_LIMIT_BYTES;
		durationLimitMs = DEFAULT_DURATION_LIMIT_MS;
		runtime.clear();
		mutationChain.clear();
		sessionCache.clear();
		for (const id of pendingFlushes.keys()) cancelScheduledFlush(id);
		for (const id of checkpointTimers.keys()) cancelScheduledFlush(id);
	},
};
