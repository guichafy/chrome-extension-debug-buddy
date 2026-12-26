import type { InterceptedResponse } from '@/types/intercepted';
import { type PlannedAction, processStageChain } from '@/domain/intercepted';
import { findMatchingRulesChain, type RequestMatchInput } from '@/domain/ruleMatching';
import type { MockAction, Rule, RuleStage } from '@/types/rules';

export interface ReplayCaptured {
	status: number;
	statusText: string;
	headers: Record<string, string>;
	body?: string;
}

export interface ReplayMock {
	status: number;
	statusPhrase?: string;
	headers: Record<string, string>;
	body?: string;
	ruleId: string;
	ruleName: string;
}

export interface ReplayView {
	captured: ReplayCaptured;
	currentMock: ReplayMock | null;
}

// Ação terminal com que as regras atuais encerrariam o estágio indicado para
// esta request, usando os dados capturados como entrada dos matchers.
export function findStageTerminal(
	request: InterceptedResponse,
	rules: Rule[],
	stage: RuleStage,
): PlannedAction | undefined {
	const base = {
		url: request.url,
		method: request.method ?? '',
		headers: request.request?.headers ?? {},
	};
	const input: RequestMatchInput =
		stage === 'request'
			? { ...base, body: request.request?.postData }
			: {
					...base,
					responseHeaders: request.response?.headers ?? request.headers,
					body: request.response?.body ?? request.body,
				};
	const { actions } = processStageChain(findMatchingRulesChain(rules, stage, input));
	const last = actions.at(-1);
	return last?.isTerminal ? last : undefined;
}

// Mock que responderia esta request. Segue a ordem da engine: o Request stage
// decide primeiro e um `block` lá encerra a busca.
function findCurrentMock(
	request: InterceptedResponse,
	rules: Rule[],
): { rule: Rule; action: MockAction } | null {
	for (const stage of ['request', 'response'] as const) {
		const terminal = findStageTerminal(request, rules, stage);
		if (terminal?.action.type === 'mock') return { rule: terminal.rule, action: terminal.action };
		if (terminal?.action.type === 'block') return null;
	}
	return null;
}

export function buildReplayView(request: InterceptedResponse, rules: Rule[]): ReplayView {
	const captured: ReplayCaptured = {
		status: request.status,
		statusText: request.statusText,
		headers: request.response?.headers ?? request.headers,
		body: request.response?.body ?? request.body,
	};

	if (!request.method) {
		return { captured, currentMock: null };
	}

	const match = findCurrentMock(request, rules);
	if (!match) return { captured, currentMock: null };

	return {
		captured,
		currentMock: {
			status: match.action.status,
			statusPhrase: match.action.statusPhrase,
			headers: match.action.headers,
			body: match.action.body,
			ruleId: match.rule.id,
			ruleName: match.rule.name,
		},
	};
}
