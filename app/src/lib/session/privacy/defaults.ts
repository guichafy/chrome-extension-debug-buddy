import type { RedactionConfig } from '../types';

const JWT_REGEX = 'eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}';

/**
 * Candidatos a número de cartão: 13–19 dígitos seguidos ou nos agrupamentos
 * impressos no cartão. Quem aplica este padrão confere bandeira e Luhn.
 */
export const CARD_NUMBER_REGEX =
	'(?<![\\w-])(?<!\\d\\.)(?:\\d{13,19}|\\d{4}(?:[ -]\\d{4}){2}[ -]\\d{1,7}|\\d{4}[ -]\\d{6}[ -]\\d{4,5})(?![\\w-])(?!\\.\\d)';

// Os padrões de senha/segredo casam só o VALOR (via lookbehind): a chave, as
// aspas e os separadores continuam no texto e o JSON continua válido.
const PASSWORD_VALUE_REGEX = '(?<="password"\\s*:\\s*")(?:[^"\\\\]|\\\\.)+';
const SECRET_VALUE_REGEX = '(?<="(?:secret|token|api[_-]?key)"\\s*:\\s*")(?:[^"\\\\]|\\\\.)+';
const CONSOLE_SECRET_VALUE_REGEX =
	'(?<=(?:password|senha|token|secret|api[_-]?key)\\s*[:=]+\\s*)\\S+';

/**
 * Padrões das versões anteriores, que corrompiam o conteúdo. A tela de
 * privacidade grava a lista inteira, então eles existem em configs salvas sem
 * que a pessoa os tenha escrito; só textos idênticos aos antigos são trocados.
 */
export const SUPERSEDED_DEFAULT_PATTERNS: Readonly<Record<string, string>> = {
	'\\b(?:\\d[ -]?){13,19}\\b': CARD_NUMBER_REGEX,
	'"password"\\s*:\\s*"[^"]+"': PASSWORD_VALUE_REGEX,
	'"(?:secret|token|api[_-]?key)"\\s*:\\s*"[^"]+"': SECRET_VALUE_REGEX,
	'(?:password|senha|token|secret|api[_-]?key)\\s*[:=]\\s*\\S+': CONSOLE_SECRET_VALUE_REGEX,
};

export const DEFAULT_REDACTION_CONFIG: RedactionConfig = {
	enabled: true,
	headerKeys: [
		'authorization',
		'cookie',
		'set-cookie',
		'x-api-key',
		'x-auth-token',
		'proxy-authorization',
	],
	headerRegex: ['^x-.*-token$', '^x-.*-secret$'],
	bodyRegex: [JWT_REGEX, CARD_NUMBER_REGEX, PASSWORD_VALUE_REGEX, SECRET_VALUE_REGEX],
	consoleEnabled: true,
	consoleRegex: [JWT_REGEX, CARD_NUMBER_REGEX, CONSOLE_SECRET_VALUE_REGEX],
	rrwebMaskAllInputs: false,
	rrwebMaskTextSelector:
		'[autocomplete^="cc-"], [name*="card" i], [name*="cvv" i], [name*="password" i], .dbb-mask, [data-dbb-mask]',
	urlBlacklist: [],
	truncateUserPaths: true,
	autoPurgeEnabled: false,
	autoPurgeRetentionDays: 30,
};

export const REDACTION_PLACEHOLDER = '[REDACTED]';
