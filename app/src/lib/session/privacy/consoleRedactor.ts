import type { ConsoleArgPreview, RedactionConfig } from '../types';
import { redactText } from './textRedactor';

/**
 * Sanitiza um array de ConsoleArgPreview substituindo matches em `description`
 * (e em `preview.properties[].value`, se presente) por REDACTION_PLACEHOLDER.
 */
export function redactConsoleArgs(
	args: ConsoleArgPreview[],
	config: RedactionConfig,
): ConsoleArgPreview[] {
	if (!config.enabled || !config.consoleEnabled) return args;
	const sweep = (s: string): string => redactText(s, config.consoleRegex);

	return args.map((arg) => ({
		...arg,
		description: sweep(arg.description),
		preview: arg.preview
			? {
					...arg.preview,
					properties: arg.preview.properties.map((p) => ({
						...p,
						value: p.value === undefined ? undefined : sweep(p.value),
					})),
				}
			: undefined,
	}));
}
