import type { RedactionConfig } from '../types';
import { redactText } from './textRedactor';

/**
 * Aplica a lista de regex de body em uma string.
 * Cada match é substituído por REDACTION_PLACEHOLDER.
 * Para conteúdo binário/non-string, o caller decide se chama ou não.
 */
export function redactBody(text: string, config: RedactionConfig): string {
	if (!config.enabled) return text;
	return redactText(text, config.bodyRegex);
}
