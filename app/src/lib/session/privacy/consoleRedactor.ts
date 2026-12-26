import type { ConsoleArgPreview, RedactionConfig } from '../types';
import { REDACTION_PLACEHOLDER } from './defaults';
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
	// Os padrões de segredo dependem do nome (`token: …`), que no preview fica
	// separado do valor.
	const sweepProperty = (name: string, value: string): string => {
		const prefix = `${name}: `;
		const swept = sweep(prefix + value);
		return swept.startsWith(prefix) ? swept.slice(prefix.length) : REDACTION_PLACEHOLDER;
	};

	return args.map((arg) => ({
		...arg,
		description: sweep(arg.description),
		preview: arg.preview
			? {
					...arg.preview,
					properties: arg.preview.properties.map((p) => ({
						...p,
						value: p.value === undefined ? undefined : sweepProperty(p.name, p.value),
					})),
				}
			: undefined,
	}));
}
