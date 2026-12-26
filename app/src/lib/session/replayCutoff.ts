import type { RrwebEvent } from './types';

/**
 * Até que timestamp a timeline do replay mostra eventos. O tempo do player conta
 * a partir do primeiro evento visual, não do início da sessão. No fim da
 * reprodução não há mais corte: um erro logo após a última mudança visual não
 * teria outro ponto em que aparecer. Sem captura visual não há playhead, então
 * tudo é mostrado.
 */
export function replayCutoff(rrwebEvents: RrwebEvent[] | undefined, currentMs: number): number {
	if (!rrwebEvents || rrwebEvents.length < 2) return Number.POSITIVE_INFINITY;
	const first = rrwebEvents[0].timestamp;
	const last = rrwebEvents[rrwebEvents.length - 1].timestamp;
	return first + currentMs >= last ? Number.POSITIVE_INFINITY : first + currentMs;
}
