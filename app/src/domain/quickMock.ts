import { i18n } from '@/i18n/instance';
import { REDACTION_PLACEHOLDER } from '@/lib/session/privacy/defaults';
import type { InterceptedResponse } from '@/types/intercepted';
import type {
	Action,
	ActionType,
	HeaderMatcher,
	Matcher,
	MockAction,
	RuleDraft,
	RuleStage,
} from '@/types/rules';

export interface QuickMockHeaderSelection {
	headerType: 'request' | 'response';
	name: string;
	value: string;
}

export interface BuildRuleDraftOptions {
	type: ActionType;
	headerMatchers: QuickMockHeaderSelection[];
	includeQueryString: boolean;
}

export type QuickMockErrorCode =
	| 'method_missing'
	| 'capture_error'
	| 'header_value_missing'
	| 'header_value_redacted'
	| 'binary_body';

export interface QuickMockError {
	code: QuickMockErrorCode;
	message: string;
}

export type BuildRuleDraftResult =
	{ ok: true; draft: RuleDraft; notice?: string } | { ok: false; error: QuickMockError };

// Subset de ActionType que o Quick Mock oferece como ponto de partida ao
// transformar uma request real em regra. Não inclui `requestModify`/
// `responseModify`/`block` — esses são criados manualmente via wizard.
export type QuickMockActionType = 'mock' | 'breakpoint' | 'transform' | 'requestDelay';

// Prefixo do nome da regra gerada = rótulo do tipo (rules:actionTypes.<tipo>).

// Stage padrão de cada tipo, usado pelo Quick Mock e pelo wizard. Mock roda no
// Request stage: promete não chamar o servidor, e no Response stage um POST
// mockado seria executado de verdade. Transform precisa do body real
// (Response). Breakpoint pós-rede também faz sentido como default quando o
// usuário pega uma request existente.
export const DEFAULT_STAGE_BY_TYPE: Readonly<Record<QuickMockActionType, RuleStage>> = {
	mock: 'request',
	breakpoint: 'response',
	transform: 'response',
	requestDelay: 'request',
};

function urlPattern(rawUrl: string, includeQueryString: boolean): string {
	const url = new URL(rawUrl);
	const base = url.host + url.pathname;
	return includeQueryString && url.search ? base + url.search : base;
}

function getResponseHeaders(req: InterceptedResponse): Record<string, string> {
	return req.response?.headers ?? req.headers;
}

function getResponseBody(req: InterceptedResponse): string | undefined {
	if (req.response && 'body' in req.response) return req.response.body;
	return req.body;
}

// O histórico guarda a resposta já redigida: o valor real não existe mais. Um
// header ocultado fica fora do mock — enviá-lo gravaria `[REDACTED]` como cookie
// ou token na página. No corpo ele permanece visível, para ser preenchido.
function isRedacted(value: string): boolean {
	return value.includes(REDACTION_PLACEHOLDER);
}

function describeRedaction(request: InterceptedResponse): string | undefined {
	const headers = Object.entries(getResponseHeaders(request))
		.filter(([, value]) => isRedacted(value))
		.map(([name]) => name);
	const notices: string[] = [];
	if (isRedacted(getResponseBody(request) ?? '')) {
		notices.push(i18n.t('rules:quickMock.redactedBody', { placeholder: REDACTION_PLACEHOLDER }));
	}
	if (headers.length > 0) {
		notices.push(i18n.t('rules:quickMock.redactedHeaders', { names: headers.join(', ') }));
	}
	return notices.length > 0 ? notices.join(' ') : undefined;
}

// Request pausada antes do envio: ainda não há resposta para copiar.
function hasNoResponse(request: InterceptedResponse): boolean {
	return request.status === 0;
}

function buildMockAction(request: InterceptedResponse): MockAction {
	// 200 é só o ponto de partida do editor; `notice` avisa que nada foi capturado.
	if (hasNoResponse(request)) return { type: 'mock', enabled: true, status: 200, headers: {} };
	const responseHeaders = Object.fromEntries(
		Object.entries(getResponseHeaders(request)).filter(([, value]) => !isRedacted(value)),
	);
	const responseBody = getResponseBody(request);
	return {
		type: 'mock',
		enabled: true,
		status: request.status,
		headers: responseHeaders,
		...(request.statusText ? { statusPhrase: request.statusText } : {}),
		...(responseBody !== undefined ? { body: responseBody } : {}),
		...(request.mimeType !== undefined ? { contentType: request.mimeType } : {}),
	};
}

function buildActionForType(type: QuickMockActionType, request: InterceptedResponse): Action {
	switch (type) {
		case 'mock':
			return buildMockAction(request);
		case 'breakpoint':
			return { type: 'breakpoint', enabled: true, description: '' };
		case 'transform':
			return { type: 'transform', enabled: true, mode: 'declarative', operations: [] };
		case 'requestDelay':
			return { type: 'requestDelay', enabled: true, timeMs: 1000 };
		default: {
			const exhaustive: never = type;
			throw new Error(`Tipo de ação não suportado: ${String(exhaustive)}`);
		}
	}
}

function isQuickMockActionType(type: ActionType): type is QuickMockActionType {
	return (
		type === 'mock' || type === 'breakpoint' || type === 'transform' || type === 'requestDelay'
	);
}

export function buildRuleDraftFromRequest(
	request: InterceptedResponse,
	options: BuildRuleDraftOptions,
): BuildRuleDraftResult {
	if (request.captureError) {
		return {
			ok: false,
			error: { code: 'capture_error', message: request.captureError },
		};
	}
	if (!request.method) {
		return {
			ok: false,
			error: {
				code: 'method_missing',
				message: i18n.t('rules:quickMock.methodMissing'),
			},
		};
	}
	if (!isQuickMockActionType(options.type)) {
		return {
			ok: false,
			error: {
				code: 'method_missing',
				message: i18n.t('rules:quickMock.unsupportedType', { type: options.type }),
			},
		};
	}

	const pattern = urlPattern(request.url, options.includeQueryString);

	const matchers: Matcher[] = [
		{ type: 'url', enabled: true, pattern, isRegex: false },
		{ type: 'method', enabled: true, method: request.method },
	];

	for (const selection of options.headerMatchers) {
		if (!selection.value) {
			return {
				ok: false,
				error: {
					code: 'header_value_missing',
					message: i18n.t('rules:quickMock.headerValueMissing', { name: selection.name }),
				},
			};
		}
		if (isRedacted(selection.value)) {
			return {
				ok: false,
				error: {
					code: 'header_value_redacted',
					message: i18n.t('rules:quickMock.headerValueRedacted', { name: selection.name }),
				},
			};
		}
		const headerMatcher: HeaderMatcher = {
			type: 'header',
			enabled: true,
			headerType: selection.headerType,
			name: selection.name,
			value: selection.value,
		};
		matchers.push(headerMatcher);
	}

	// O corpo do mock é texto; copiar bytes brutos geraria um arquivo corrompido.
	if (
		options.type === 'mock' &&
		request.bodyEncoding === 'binary' &&
		getResponseBody(request) !== undefined
	) {
		return {
			ok: false,
			error: { code: 'binary_body', message: i18n.t('rules:quickMock.binaryBody') },
		};
	}

	const action = buildActionForType(options.type, request);
	// Header de resposta só existe depois da rede: um mock que depende dele
	// precisa rodar no Response stage para poder casar.
	const needsResponse = options.headerMatchers.some((h) => h.headerType === 'response');
	const stage =
		options.type === 'mock' && needsResponse ? 'response' : DEFAULT_STAGE_BY_TYPE[options.type];

	const draft: RuleDraft = {
		name: i18n.t('rules:quickMock.ruleName', {
			prefix: i18n.t(`rules:actionTypes.${options.type}`),
			pattern,
		}),
		enabled: true,
		stage,
		matchers,
		actions: [action],
	};

	const describeMockSource = () =>
		hasNoResponse(request) ? i18n.t('rules:quickMock.noResponseYet') : describeRedaction(request);
	const notice = options.type === 'mock' ? describeMockSource() : undefined;
	return { ok: true, draft, ...(notice ? { notice } : {}) };
}
