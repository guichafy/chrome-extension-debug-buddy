import type { RedactionConfig } from '../types';
import { DEFAULT_REDACTION_CONFIG, SUPERSEDED_DEFAULT_PATTERNS } from './defaults';

const STORAGE_KEY = 'privacyConfig';

function validateRegexList(label: string, list: string[]): void {
	for (const r of list) {
		// Lança SyntaxError se inválida — sem fallback (regra do projeto).
		new RegExp(r);
	}
	void label;
}

export function validateRedactionConfig(config: RedactionConfig): void {
	validateRegexList('headerRegex', config.headerRegex);
	validateRegexList('bodyRegex', config.bodyRegex);
	validateRegexList('consoleRegex', config.consoleRegex);
	if (config.autoPurgeRetentionDays < 1 || !Number.isFinite(config.autoPurgeRetentionDays)) {
		throw new RangeError('autoPurgeRetentionDays deve ser >= 1');
	}
}

function replaceSupersededPatterns(patterns: string[]): string[] {
	return patterns.map((pattern) =>
		Object.hasOwn(SUPERSEDED_DEFAULT_PATTERNS, pattern)
			? SUPERSEDED_DEFAULT_PATTERNS[pattern]
			: pattern,
	);
}

export async function getPrivacyConfig(): Promise<RedactionConfig> {
	const stored = await chrome.storage.local.get(STORAGE_KEY);
	const raw = stored[STORAGE_KEY] as Partial<RedactionConfig> | undefined;
	if (!raw) return DEFAULT_REDACTION_CONFIG;
	const merged: RedactionConfig = { ...DEFAULT_REDACTION_CONFIG, ...raw };
	return {
		...merged,
		bodyRegex: replaceSupersededPatterns(merged.bodyRegex),
		consoleRegex: replaceSupersededPatterns(merged.consoleRegex),
	};
}

export async function setPrivacyConfig(config: RedactionConfig): Promise<void> {
	validateRedactionConfig(config);
	await chrome.storage.local.set({ [STORAGE_KEY]: config });
}

// A retenção não interfere no que é gravado.
export function sameCaptureRedaction(a: RedactionConfig, b: RedactionConfig): boolean {
	const relevant = ({
		autoPurgeEnabled: _enabled,
		autoPurgeRetentionDays: _days,
		...capture
	}: RedactionConfig) => JSON.stringify(Object.entries(capture).sort());
	return relevant(a) === relevant(b);
}

/** Quantidade de padrões de uma lista, inclusive das resumidas por `toRedactionApplied`. */
export function countRegexes(list: string[]): number {
	const summary = list.length === 1 ? list[0].match(/^<(\d+) regex\(es\)>$/) : null;
	return summary ? Number(summary[1]) : list.length;
}

export function toRedactionApplied(config: RedactionConfig): RedactionConfig {
	return {
		...config,
		headerRegex: config.headerRegex.length > 0 ? [`<${config.headerRegex.length} regex(es)>`] : [],
		bodyRegex: config.bodyRegex.length > 0 ? [`<${config.bodyRegex.length} regex(es)>`] : [],
		consoleRegex:
			config.consoleRegex.length > 0 ? [`<${config.consoleRegex.length} regex(es)>`] : [],
	};
}
