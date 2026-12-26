import { isFullyDescribed } from './consoleArgs';
import type { ConsoleArgPreview, SessionEvent } from './types';

type ConsoleEv = Extract<SessionEvent, { type: 'console' }>;

export type CoalesceResult = { coalesced: true; event: ConsoleEv } | { coalesced: false };

function argsKey(args: ConsoleArgPreview[]): string {
	return JSON.stringify(args.map((a) => [a.type, a.description, a.preview]));
}

function isConsole(ev: SessionEvent): ev is ConsoleEv {
	return ev.type === 'console';
}

export function tryCoalesceConsole(prev: SessionEvent, next: ConsoleEv): CoalesceResult {
	if (!isConsole(prev)) return { coalesced: false };
	if (prev.level !== next.level) return { coalesced: false };
	if (prev.source !== next.source) return { coalesced: false };
	if (prev.phaseId !== next.phaseId) return { coalesced: false };
	// Dois objetos podem ter o mesmo resumo e conteúdo diferente: agrupá-los
	// afirmaria uma repetição que não houve.
	if (!next.args.every(isFullyDescribed)) return { coalesced: false };
	if (argsKey(prev.args) !== argsKey(next.args)) return { coalesced: false };
	const merged: ConsoleEv = {
		...prev,
		coalesceCount: (prev.coalesceCount ?? 1) + 1,
	};
	return { coalesced: true, event: merged };
}
