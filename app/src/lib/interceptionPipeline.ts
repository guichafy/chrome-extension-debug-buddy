// Pipeline de execução das chains casadas pela engine de matching, nos dois
// estágios. Cada applier encapsula UMA action e seus
// side-effects no CDP; `executeChain` orquestra um `PlannedAction[]` parando
// no primeiro terminal. Os appliers recebem um `ExecutionContext` injetado
// para que os testes mockem `sendDebuggerCommand`/`wait` sem precisar de
// `chrome.debugger`.
//
// Regra do projeto "no fallbacks" vale aqui: nenhum applier engole erros do
// CDP. Falha de fulfillRequest/failRequest/continueRequest sobe pro caller.

import { applyBodyOperations, applyHeaderOps, type PlannedAction } from '@/domain/intercepted';
import { applyTransformToBody } from '@/domain/transformExecutor';
import {
	type BodyEncoding,
	encodeBodyToBase64,
	getHeaderValue,
	getHttpStatusPhrase,
	type HeaderEntry,
	headersRecordToArray,
	parseJsonBody,
	toCdpResponsePhrase,
	validateMockBody,
} from '@/domain/http';
import type { AppliedType } from '@/types/intercepted';
import type {
	Action,
	ActionType,
	BlockAction,
	BreakpointAction,
	MockAction,
	RequestDelayAction,
	RequestModifyAction,
	ResponseModifyAction,
	Rule,
	RuleStage,
	TransformAction,
} from '@/types/rules';
import { buildRequestContinueParams, buildResponseReleaseCommand } from './cdpRelease';

export type Stage = RuleStage;

// Snapshot mutável que atravessa o chain no Request stage. Reflete o estado
// "vivo" da requisição após cada modifier — `applyRequestModify` retorna um
// snapshot novo que substitui o anterior dentro do `executeChain`.
export interface RequestSnapshot {
	url: string;
	method: string;
	headers: Record<string, string>;
	postData?: string;
}

// Snapshot equivalente para Response stage. `applyResponseModify` e os
// terminais que produzem resposta (mock) substituem o snapshot.
export interface ResponseSnapshot {
	status: number;
	statusPhrase: string;
	headers: Record<string, string>;
	body?: string;
	/** Ausente = texto. Ver `BodyEncoding` em `@/domain/http`. */
	bodyEncoding?: BodyEncoding;
	/**
	 * Lista exata recebida do servidor, com nomes repetidos (`Set-Cookie`) que o
	 * Record não consegue representar. Só existe no snapshot original.
	 */
	headerEntries?: HeaderEntry[];
}

// Entrada na fila de interceptações pendentes — gerada por breakpoint em
// qualquer stage. Substitui o `pendingResponses` legado e carrega contexto
// suficiente pra UI montar EditRequestSheet (stage='request') ou
// EditResponseSheet (stage='response'). Phase 5 finaliza a migração.
export interface PendingInterception {
	stage: Stage;
	requestId: string;
	ruleId: string;
	description?: string;
	url: string;
	method: string;
	request: {
		headers: Record<string, string>;
		postData?: string;
	};
	response?: ResponseSnapshot;
}

// Entrada como o service worker a guarda: o estado exibido/editável na UI
// (campos de `PendingInterception`) mais o que o Chrome tem em mãos. Quem
// libera a request compara os dois — sem `original`, o que as ações anteriores
// ao breakpoint modificaram se perderia na aprovação.
export interface QueuedInterception extends PendingInterception {
	original: { request: RequestSnapshot; response?: ResponseSnapshot };
}

export type AdvancedTransformResult = { ok: true; output: unknown } | { ok: false; error: string };

// Dependências externas que cada applier precisa. Injetadas para testabilidade.
// `sendDebuggerCommand` é o wrapper sobre `chrome.debugger.sendCommand`.
// `wait` é Promise<void> baseada em setTimeout.
// `enqueuePendingInterception` empurra pra fila do background (e dispara
// broadcast `newPendingInterception`).
export interface ExecutionContext {
	sendDebuggerCommand: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
	wait: (ms: number) => Promise<void>;
	enqueuePendingInterception: (entry: QueuedInterception) => void;
	/** Roda o script do Transform avançado fora do service worker (sandbox). */
	runAdvancedTransform: (script: string, response: unknown) => Promise<AdvancedTransformResult>;
}

const APPLIED_TYPE_BY_ACTION: Record<Exclude<ActionType, 'breakpoint'>, AppliedType> = {
	requestDelay: 'latency',
	requestModify: 'requestModify',
	responseModify: 'responseModify',
	transform: 'transform',
	mock: 'mock',
	block: 'block',
};

function appliedTypeOf(action: Action, stage: Stage): AppliedType {
	if (action.type !== 'breakpoint') return APPLIED_TYPE_BY_ACTION[action.type];
	return stage === 'request' ? 'requestBreakpoint' : 'responseBreakpoint';
}

// Falha de uma ação da chain. Mantém a mensagem original e diz qual ação falhou
// e o que já tinha rodado, para o histórico registrar o que de fato aconteceu.
export class ChainActionError extends Error {
	constructor(
		readonly actionType: ActionType,
		readonly appliedTypes: AppliedType[],
		cause: unknown,
	) {
		super(cause instanceof Error ? cause.message : String(cause), { cause });
		this.name = 'ChainActionError';
	}
}

export type TerminalKind = 'mock' | 'block' | 'breakpoint';

export interface ChainResult {
	terminated: boolean;
	terminalKind: TerminalKind | null;
	appliedTypes: AppliedType[];
	requestSnapshot: RequestSnapshot;
	responseSnapshot?: ResponseSnapshot;
	// Indica se algum applier (ou o release final do executor) já entregou um
	// comando CDP que libera o request pausado — useful para o caller decidir
	// se ainda precisa orquestrar pass-through.
	cdpReleased: boolean;
}

// ============================================================================
// Appliers — cada um lida com UMA action.
// ============================================================================

export async function applyRequestDelay(
	action: RequestDelayAction,
	ctx: ExecutionContext,
): Promise<void> {
	await ctx.wait(action.timeMs);
}

export function applyRequestModify(
	action: RequestModifyAction,
	snapshot: RequestSnapshot,
): RequestSnapshot {
	const url = action.url ?? snapshot.url;
	const method = action.method ?? snapshot.method;
	const headers = applyHeaderOps(snapshot.headers, action);

	let postData = snapshot.postData;
	if (action.body !== undefined) {
		postData = action.body;
	} else if (action.bodyOperations && action.bodyOperations.length > 0) {
		const result = applyBodyOperations(postData, action.bodyOperations);
		if (!result.ok) {
			throw new Error(result.error);
		}
		postData = result.body;
	}

	const next: RequestSnapshot = {
		url,
		method,
		headers,
		...(postData !== undefined ? { postData } : {}),
	};
	return next;
}

export async function applyRequestBlock(
	action: BlockAction,
	requestId: string,
	ctx: ExecutionContext,
): Promise<void> {
	await ctx.sendDebuggerCommand('Fetch.failRequest', {
		requestId,
		errorReason: action.errorReason,
	});
}

// Aplica mock no Request stage (curto-circuita a rede). Reusa a mesma lógica
// de Response stage pois a CDP Fetch.fulfillRequest é igual em ambos.
export async function applyRequestMock(
	action: MockAction,
	requestId: string,
	requestMethod: string,
	ctx: ExecutionContext,
): Promise<ResponseSnapshot> {
	return emitMockFulfill(action, requestId, requestMethod, ctx);
}

export function applyRequestBreakpoint(
	action: BreakpointAction,
	requestId: string,
	originalRequest: RequestSnapshot,
	snapshot: RequestSnapshot,
	rule: Rule,
	ctx: ExecutionContext,
): void {
	const entry: QueuedInterception = {
		stage: 'request',
		requestId,
		ruleId: rule.id,
		...(action.description ? { description: action.description } : {}),
		url: snapshot.url,
		method: snapshot.method,
		request: {
			headers: snapshot.headers,
			...(snapshot.postData !== undefined ? { postData: snapshot.postData } : {}),
		},
		original: { request: originalRequest },
	};
	ctx.enqueuePendingInterception(entry);
}

export function applyResponseModify(
	action: ResponseModifyAction,
	snapshot: ResponseSnapshot,
): ResponseSnapshot {
	const status = action.status ?? snapshot.status;
	let statusPhrase: string;
	if (action.statusPhrase !== undefined) {
		statusPhrase = action.statusPhrase;
	} else if (action.status !== undefined) {
		statusPhrase = getHttpStatusPhrase(status);
	} else {
		statusPhrase = snapshot.statusPhrase;
	}
	const headers = applyHeaderOps(snapshot.headers, action);

	let body = snapshot.body;
	let bodyEncoding = snapshot.bodyEncoding;
	if (action.body !== undefined) {
		body = action.body;
		bodyEncoding = 'text';
	} else if (action.bodyOperations && action.bodyOperations.length > 0) {
		const result = applyBodyOperations(body, action.bodyOperations);
		if (!result.ok) {
			throw new Error(result.error);
		}
		body = result.body;
	}

	return {
		status,
		statusPhrase,
		headers,
		...(body !== undefined ? { body } : {}),
		...(bodyEncoding !== undefined ? { bodyEncoding } : {}),
	};
}

// Transform: primeiro status, headers e `replaceBody`; depois as operações ou o
// script, que atuam sobre o corpo já substituído. Só estes dois últimos exigem
// corpo JSON — uma regra que mexe apenas em headers vale para HTML e 204. Falha
// (corpo ausente, JSON inválido, script com erro) lança: devolver a resposta
// intacta esconderia que a regra não funcionou.
export async function applyTransform(
	action: TransformAction,
	received: ResponseSnapshot,
	ctx: ExecutionContext,
): Promise<ResponseSnapshot> {
	const snapshot = applyResponseModify(
		{
			type: 'responseModify',
			enabled: true,
			status: action.status,
			addHeaders: action.addHeaders,
			removeHeaders: action.removeHeaders,
			body: action.replaceBody,
		},
		received,
	);
	const isAdvanced = action.mode === 'advanced';
	if (!isAdvanced && (action.operations ?? []).length === 0) return snapshot;

	if (snapshot.body === undefined) {
		throw new Error('corpo da resposta não disponível');
	}

	if (isAdvanced) {
		const script = action.advancedScript ?? '';
		if (script.trim().length === 0) {
			throw new Error('script avançado vazio — escreva o corpo da função antes de salvar.');
		}
		let parsed: unknown;
		try {
			parsed = parseJsonBody(snapshot.body);
		} catch (error) {
			throw new Error(`body não é JSON válido: ${(error as Error).message}`);
		}
		const result = await ctx.runAdvancedTransform(script, parsed);
		if (!result.ok) throw new Error(result.error);
		// `undefined` some na mensagem entre offscreen e service worker, e
		// `JSON.stringify` o devolve como está: a página receberia um corpo vazio.
		const body: string | undefined = JSON.stringify(result.output);
		if (body === undefined) {
			throw new Error('o script não retornou nenhum valor — termine com `return response;`');
		}
		return { ...snapshot, body, bodyEncoding: 'text' };
	}

	const result = applyTransformToBody(action, snapshot.body);
	if (!result.ok) throw new Error(result.error);
	return { ...snapshot, body: result.body };
}

export async function applyResponseMock(
	action: MockAction,
	requestId: string,
	requestMethod: string,
	ctx: ExecutionContext,
): Promise<ResponseSnapshot> {
	return emitMockFulfill(action, requestId, requestMethod, ctx);
}

export function applyResponseBreakpoint(
	action: BreakpointAction,
	requestId: string,
	requestSnapshot: RequestSnapshot,
	originalResponse: ResponseSnapshot,
	responseSnapshot: ResponseSnapshot,
	rule: Rule,
	ctx: ExecutionContext,
): void {
	const entry: QueuedInterception = {
		stage: 'response',
		requestId,
		ruleId: rule.id,
		...(action.description ? { description: action.description } : {}),
		url: requestSnapshot.url,
		method: requestSnapshot.method,
		request: {
			headers: requestSnapshot.headers,
			...(requestSnapshot.postData !== undefined ? { postData: requestSnapshot.postData } : {}),
		},
		response: responseSnapshot,
		// A request já foi enviada: só a resposta ainda pode mudar.
		original: { request: requestSnapshot, response: originalResponse },
	};
	ctx.enqueuePendingInterception(entry);
}

// ============================================================================
// Helpers internos
// ============================================================================

async function emitMockFulfill(
	action: MockAction,
	requestId: string,
	requestMethod: string,
	ctx: ExecutionContext,
): Promise<ResponseSnapshot> {
	const headers = { ...action.headers };
	if (action.contentType && !getHeaderValue(headers, 'content-type')) {
		headers['Content-Type'] = action.contentType;
	}
	const headerArray = headersRecordToArray(headers);
	const bodyValidation = validateMockBody(requestMethod, action.status, action.body);
	const statusPhrase = getHttpStatusPhrase(action.status, action.statusPhrase);

	const params: Record<string, unknown> = {
		requestId,
		responseCode: action.status,
		responsePhrase: toCdpResponsePhrase(statusPhrase),
		responseHeaders: headerArray,
	};
	if (bodyValidation.shouldSendBody) {
		params.body = encodeBodyToBase64(bodyValidation.body);
	}

	await ctx.sendDebuggerCommand('Fetch.fulfillRequest', params);

	return {
		status: action.status,
		statusPhrase,
		headers,
		...(bodyValidation.shouldSendBody ? { body: bodyValidation.body } : {}),
	};
}

function requireResponse(snapshot: ResponseSnapshot | undefined, action: Action): ResponseSnapshot {
	if (!snapshot) {
		throw new Error(
			`executeChain: response snapshot ausente — ${action.type} no Response stage exige resposta capturada.`,
		);
	}
	return snapshot;
}

// ============================================================================
// Orchestrator
// ============================================================================

export async function executeChain(
	plan: PlannedAction[],
	requestId: string,
	stage: Stage,
	initial: { request: RequestSnapshot; response?: ResponseSnapshot },
	ctx: ExecutionContext,
): Promise<ChainResult> {
	let requestSnapshot = initial.request;
	let responseSnapshot = initial.response;
	const appliedTypes: AppliedType[] = [];
	let terminalKind: TerminalKind | null = null;
	let cdpReleased = false;

	for (const { action, rule } of plan) {
		try {
			switch (action.type) {
				case 'requestDelay':
					await applyRequestDelay(action, ctx);
					break;
				case 'requestModify':
					requestSnapshot = applyRequestModify(action, requestSnapshot);
					break;
				case 'block':
					await applyRequestBlock(action, requestId, ctx);
					cdpReleased = true;
					break;
				case 'mock':
					responseSnapshot =
						stage === 'request'
							? await applyRequestMock(action, requestId, requestSnapshot.method, ctx)
							: await applyResponseMock(action, requestId, requestSnapshot.method, ctx);
					cdpReleased = true;
					break;
				case 'breakpoint':
					// Quem libera a request é a UI ao aprovar: cdpReleased segue false.
					if (stage === 'request') {
						applyRequestBreakpoint(action, requestId, initial.request, requestSnapshot, rule, ctx);
					} else {
						applyResponseBreakpoint(
							action,
							requestId,
							requestSnapshot,
							requireResponse(initial.response, action),
							requireResponse(responseSnapshot, action),
							rule,
							ctx,
						);
					}
					break;
				case 'responseModify':
					responseSnapshot = applyResponseModify(action, requireResponse(responseSnapshot, action));
					break;
				case 'transform':
					responseSnapshot = await applyTransform(
						action,
						requireResponse(responseSnapshot, action),
						ctx,
					);
					break;
			}
		} catch (error) {
			throw new ChainActionError(
				action.type,
				[...appliedTypes, appliedTypeOf(action, stage)],
				error,
			);
		}
		appliedTypes.push(appliedTypeOf(action, stage));
		if (action.type === 'mock' || action.type === 'block' || action.type === 'breakpoint') {
			terminalKind = action.type;
			break;
		}
	}
	const terminated = terminalKind !== null;

	// Plan vazio = caller orquestra o pass-through (continueRequest sem mods).
	// Executor não emite nada para não duplicar.
	const lastAction = plan.at(-1)?.action;
	if (!terminated && lastAction) {
		try {
			await releaseModified();
		} catch (error) {
			throw new ChainActionError(lastAction.type, appliedTypes, error);
		}
		cdpReleased = true;
	}

	async function releaseModified(): Promise<void> {
		if (stage === 'request') {
			const params = buildRequestContinueParams(requestId, initial.request, requestSnapshot);
			await ctx.sendDebuggerCommand('Fetch.continueRequest', params);
			return;
		}
		const { method, params } =
			initial.response && responseSnapshot
				? buildResponseReleaseCommand(requestId, initial.response, responseSnapshot)
				: { method: 'Fetch.continueRequest', params: { requestId } };
		await ctx.sendDebuggerCommand(method, params);
	}

	return {
		terminated,
		terminalKind,
		appliedTypes,
		requestSnapshot,
		...(responseSnapshot !== undefined ? { responseSnapshot } : {}),
		cdpReleased,
	};
}
