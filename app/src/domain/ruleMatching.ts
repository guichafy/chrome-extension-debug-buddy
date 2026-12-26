import type { Action, Matcher, Rule, RuleStage } from '../types/rules';
import { isMatcherValidForStage, isTerminalAction } from '../types/rules';
import { getHeaderValue } from './http';

export interface RequestMatchInput {
	url: string;
	method: string;
	/** Headers da request. */
	headers: Record<string, string>;
	/** Só existe no Response stage. */
	responseHeaders?: Record<string, string>;
	/** `postData` no Request stage; corpo da resposta no Response stage. */
	body?: string;
}

// Resultado de `findMatchingRulesChain`: lista ordenada (na ordem do array
// `rules`) das regras que casaram o input no stage em questão. Cada item
// carrega o subconjunto de `actions` da regra que está habilitado (matchers
// já passaram). O caller decide como achatar/cortar o chain — ver
// `flattenChainActions` em `domain/intercepted.ts`.
export interface MatchedRule {
	rule: Rule;
	actions: Action[];
}

// Converte um padrão com wildcards `*` para uma RegExp ancorada-em-trecho que
// pode ser testada contra a URL. Apenas `*` é tratado como meta-caractere; os
// demais são escapados literalmente.
function wildcardToRegex(pattern: string): RegExp {
	const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
	const withWildcard = escaped.replace(/\*/g, '.*');
	return new RegExp(withWildcard);
}

function methodMatcherCasaInput(matcherMethod: string | string[], inputMethod: string): boolean {
	if (Array.isArray(matcherMethod)) {
		if (matcherMethod.length === 0) return false;
		if (matcherMethod.includes('ANY')) return true;
		return matcherMethod.includes(inputMethod);
	}
	if (!matcherMethod) return false;
	return matcherMethod === 'ANY' || matcherMethod === inputMethod;
}

// Matching stage-aware. Dado ausente nunca casa: um matcher que não pôde ser
// verificado não autoriza a regra a agir sobre a request.
function singleMatcherMatches(
	matcher: Matcher,
	input: RequestMatchInput,
	stage: RuleStage,
): boolean {
	if (!matcher.enabled) return true;

	switch (matcher.type) {
		case 'url':
			if (!matcher.pattern) return false;
			if (matcher.isRegex) {
				try {
					return new RegExp(matcher.pattern).test(input.url);
				} catch (error) {
					console.error(`Erro ao processar expressão regular '${matcher.pattern}':`, error);
					return false;
				}
			}
			if (matcher.pattern.includes('*')) {
				return wildcardToRegex(matcher.pattern).test(input.url);
			}
			return input.url.includes(matcher.pattern);

		case 'method':
			return methodMatcherCasaInput(matcher.method, input.method);

		case 'header':
			if (!matcher.name || !matcher.value || !matcher.headerType) return false;
			if (matcher.headerType === 'response') {
				return (
					input.responseHeaders !== undefined &&
					getHeaderValue(input.responseHeaders, matcher.name) === matcher.value
				);
			}
			return getHeaderValue(input.headers, matcher.name) === matcher.value;

		case 'body':
			if (!matcher.pattern) return false;
			if (input.body === undefined) return false;
			if (matcher.contentType && !contentTypeMatches(matcher.contentType, input, stage)) {
				return false;
			}
			if (!matcher.isRegex) return input.body.includes(matcher.pattern);
			try {
				return new RegExp(matcher.pattern).test(input.body);
			} catch (error) {
				console.error(`Erro ao processar expressão regular '${matcher.pattern}':`, error);
				return false;
			}

		default:
			return false;
	}
}

// Content-Type de quem carrega o corpo avaliado: a request ou a resposta.
function contentTypeMatches(expected: string, input: RequestMatchInput, stage: RuleStage): boolean {
	const headers = stage === 'response' ? input.responseHeaders : input.headers;
	const actual = headers && getHeaderValue(headers, 'content-type');
	return actual?.toLowerCase().includes(expected.trim().toLowerCase()) ?? false;
}

/** Alguma regra ativa deste stage depende do corpo para decidir se casa? */
export function rulesNeedBody(rules: Rule[], stage: RuleStage): boolean {
	return rules.some(
		(rule) =>
			rule.enabled &&
			rule.stage === stage &&
			rule.matchers.some((matcher) => matcher.enabled && matcher.type === 'body'),
	);
}

function matcherMatches(rule: Rule, input: RequestMatchInput, stage: RuleStage): boolean {
	return rule.matchers.every((matcher) => singleMatcherMatches(matcher, input, stage));
}

// Resultado de validação cruzada matcher × stage. Usado pela UI (Phase 4) para
// bloquear matchers inválidos no editor, e pelo engine no carregamento de
// regras para rejeitar configurações inconsistentes vindas de import legado.
export type MatcherValidationResult =
	{ ok: true } | { ok: false; errors: Array<{ matcher: Matcher; reason: string }> };

export function validateMatchersForStage(
	matchers: Matcher[],
	stage: RuleStage,
): MatcherValidationResult {
	const errors: Array<{ matcher: Matcher; reason: string }> = [];
	for (const matcher of matchers) {
		if (isMatcherValidForStage(matcher, stage)) continue;
		// O único caso de invalidação hoje é header.headerType='response' em
		// regras request. Estendemos `reason` para mensagens específicas em
		// futuras invalidações.
		errors.push({
			matcher,
			reason: `Matcher inválido para stage='${stage}': ${matcher.type}${
				matcher.type === 'header' ? ` (headerType='${matcher.headerType}')` : ''
			}.`,
		});
	}
	return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

// Retorna pass/outcome por matcher para alimentar o painel de preview do
// editor. Matchers desabilitados aparecem como "ignorado" (pass=true) para
// refletir o comportamento de runtime. O texto exibido é montado pela UI a
// partir do `outcome` (i18n) — este módulo também roda no service worker e
// não carrega catálogo de idioma.
export type MatcherCheckOutcome =
	| 'disabled'
	| 'emptyPattern'
	| 'noMethodSelected'
	| 'match'
	| 'noMatch'
	// O preview não tem headers nem corpo de exemplo: o matcher só é verificado
	// contra o tráfego real.
	| 'notEvaluated';

export interface MatcherCheck {
	matcher: Matcher;
	pass: boolean;
	outcome: MatcherCheckOutcome;
}

export interface MatchersExplanation {
	overall: boolean;
	checks: MatcherCheck[];
}

// Amostra digitada no preview: só URL e método são conhecidos com certeza.
export type MatcherSample = Pick<RequestMatchInput, 'url' | 'method'> & Partial<RequestMatchInput>;

function canEvaluate(matcher: Matcher, sample: MatcherSample): boolean {
	if (matcher.type === 'body') return sample.body !== undefined;
	if (matcher.type !== 'header') return true;
	return (
		(matcher.headerType === 'response' ? sample.responseHeaders : sample.headers) !== undefined
	);
}

export function explainMatchers(
	matchers: Matcher[],
	sample: MatcherSample,
	stage: RuleStage = 'response',
): MatchersExplanation {
	if (matchers.length === 0) {
		return { overall: false, checks: [] };
	}
	const input: RequestMatchInput = { headers: {}, ...sample };
	const checks: MatcherCheck[] = matchers.map((matcher) => {
		if (!matcher.enabled) {
			return { matcher, pass: true, outcome: 'disabled' };
		}
		if (!canEvaluate(matcher, sample)) {
			return { matcher, pass: true, outcome: 'notEvaluated' };
		}
		const pass = singleMatcherMatches(matcher, input, stage);
		if (matcher.type === 'url' && matcher.pattern.length === 0) {
			return { matcher, pass: false, outcome: 'emptyPattern' };
		}
		if (matcher.type === 'method') {
			const methods = Array.isArray(matcher.method) ? matcher.method : [matcher.method];
			if (methods.length === 0) {
				return { matcher, pass: false, outcome: 'noMethodSelected' };
			}
		}
		return { matcher, pass, outcome: pass ? 'match' : 'noMatch' };
	});
	const evaluated = checks.filter((c) => c.matcher.enabled && c.outcome !== 'notEvaluated');
	const overall = evaluated.length > 0 && evaluated.every((c) => c.pass);
	return { overall, checks };
}

// Entrypoint do matching. Itera as regras do storage na ordem
// definida pelo usuário (drag-drop na UI = ordem no array), filtra:
//   1. Regras com `enabled: false` são puladas.
//   2. Regras de stage diferente são puladas.
//   3. Matchers inválidos para o stage (header de response em stage=request)
//      fazem a regra como um todo falhar — engine não tenta carregar regra
//      inválida (Phase 4 validará na UI; aqui agimos defensivamente).
//   4. `matcherMatches` valida que todos os matchers habilitados casam.
// Retorna a chain ORDENADA de regras casadas — quem executa decide quando
// cortar pelo primeiro terminal (`flattenChainActions`).
export function findMatchingRulesChain(
	rules: Rule[],
	stage: RuleStage,
	input: RequestMatchInput,
): MatchedRule[] {
	const chain: MatchedRule[] = [];
	for (const rule of rules) {
		if (!rule.enabled) continue;
		if (rule.stage !== stage) continue;
		const validation = validateMatchersForStage(rule.matchers, stage);
		if (!validation.ok) continue;
		if (!matcherMatches(rule, input, stage)) continue;
		const enabledActions = rule.actions.filter((a) => a.enabled);
		if (enabledActions.length === 0) continue;
		chain.push({ rule, actions: enabledActions });
		// Se a última action habilitada desta regra é terminal, o chain corta
		// aqui — nenhuma regra subsequente executa. A validação do schema
		// (Phase 4) garante que terminal só aparece na última posição.
		const lastAction = enabledActions[enabledActions.length - 1];
		if (isTerminalAction(lastAction)) break;
	}
	return chain;
}
