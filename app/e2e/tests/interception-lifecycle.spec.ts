import { expect, test } from '@playwright/test';
import type { Rule } from '../../src/types/rules';
import { attachDebuggerToTarget } from '../helpers/debugger';
import { getExtensionId, launchExtensionContext } from '../helpers/extension';
import { seedRules } from '../helpers/seed';

interface FetchResult {
	ok: boolean;
	status: number;
	body: string | null;
	error?: string;
}

function baseRule(overrides: Partial<Rule>): Rule {
	const now = Date.now();
	return {
		id: 'e2e-lifecycle',
		name: 'rule',
		enabled: true,
		stage: 'response',
		matchers: [],
		actions: [],
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
}

async function runFetch(page: import('@playwright/test').Page, url: string): Promise<FetchResult> {
	return (await page.evaluate(async (targetUrl) => {
		const w = window as unknown as {
			runFetch: (url: string, opts?: RequestInit) => Promise<FetchResult>;
		};
		return w.runFetch(targetUrl);
	}, url)) as FetchResult;
}

async function getTabId(optionsPage: import('@playwright/test').Page): Promise<number> {
	return optionsPage.evaluate(async () => {
		const { targetTabInfo } = await chrome.storage.local.get('targetTabInfo');
		const id = (targetTabInfo as { id?: number | null } | undefined)?.id;
		if (typeof id !== 'number') throw new Error('targetTabInfo.id ausente');
		return id;
	});
}

async function readSessions(optionsPage: import('@playwright/test').Page) {
	return optionsPage.evaluate(
		() =>
			new Promise<
				Array<{
					id: string;
					endedAt: number | null;
					tabId?: number;
				}>
			>((resolve, reject) => {
				const req = indexedDB.open('debugger-extension-db');
				req.onerror = () => reject(req.error);
				req.onsuccess = () => {
					const db = req.result;
					const getAll = db.transaction('sessions').objectStore('sessions').getAll();
					getAll.onerror = () => reject(getAll.error);
					getAll.onsuccess = () => {
						const sessions = getAll.result as Array<{
							id: string;
							endedAt: number | null;
							tabId?: number;
						}>;
						db.close();
						resolve(sessions);
					};
				};
			}),
	);
}

test('stop com breakpoint pendente libera o fetch e limpa pendências', async () => {
	const context = await launchExtensionContext();
	try {
		const extId = await getExtensionId(context);
		await seedRules(context, [
			baseRule({
				id: 'e2e-lifecycle-breakpoint',
				name: 'Breakpoint on /api/echo',
				stage: 'request',
				matchers: [{ type: 'url', enabled: true, pattern: '/api/echo', isRegex: false }],
				actions: [{ type: 'breakpoint', enabled: true, description: 'pausa antes do envio' }],
			}),
		]);

		const targetPage = await context.newPage();
		await targetPage.goto('http://localhost:3100/target.html');
		const optionsPage = await attachDebuggerToTarget(context, extId, targetPage);

		// Fetch fica pendurado no breakpoint até a UI resolver ou o stop liberar.
		const fetchPromise = runFetch(targetPage, '/api/echo');

		await expect
			.poll(
				() =>
					optionsPage.evaluate(async () => {
						const response = await chrome.runtime.sendMessage({
							action: 'getPendingInterceptions',
						});
						return Object.keys(response?.pendingInterceptions ?? {}).length;
					}),
				{ timeout: 10_000 },
			)
			.toBe(1);

		await optionsPage.getByRole('button', { name: /parar análise/i }).click();
		await expect(optionsPage.getByRole('button', { name: /iniciar análise/i })).toBeVisible();

		const result = await fetchPromise;
		expect(result.ok).toBe(true);
		expect(result.status).toBe(200);
		const body = JSON.parse(result.body ?? '{}') as { headers?: Record<string, string> };
		expect(body.headers).toBeDefined();

		const tabId = await getTabId(optionsPage);
		const state = await optionsPage.evaluate(async (id) => {
			const [pending, responses, debugging, recording] = await Promise.all([
				chrome.runtime.sendMessage({ action: 'getPendingInterceptions' }),
				chrome.runtime.sendMessage({ action: 'getPendingResponses' }),
				chrome.runtime.sendMessage({ action: 'getDebuggingStatus' }),
				chrome.runtime.sendMessage({ action: 'getRecordingStatus', tabId: id }),
			]);
			return { pending, responses, debugging, recording };
		}, tabId);
		expect(state.pending.pendingInterceptions).toEqual({});
		expect(state.responses.pendingResponses).toEqual({});
		expect(state.debugging.isDebugging).toBe(false);
		expect(state.recording.active).toBe(false);

		const sessions = await readSessions(optionsPage);
		expect(sessions.length).toBeGreaterThan(0);
		expect(sessions.every((session) => session.endedAt !== null)).toBe(true);
	} finally {
		await context.close();
	}
});

test('fechar a aba alvo durante gravação encerra a sessão e limpa o estado', async () => {
	const context = await launchExtensionContext();
	try {
		const extId = await getExtensionId(context);
		const targetPage = await context.newPage();
		await targetPage.goto('http://localhost:3100/target.html');
		const optionsPage = await attachDebuggerToTarget(context, extId, targetPage);

		const tabId = await getTabId(optionsPage);
		await expect
			.poll(
				() =>
					optionsPage.evaluate(async (id) => {
						const response = await chrome.runtime.sendMessage({
							action: 'getRecordingStatus',
							tabId: id,
						});
						return response?.active === true;
					}, tabId),
				{ timeout: 10_000 },
			)
			.toBe(true);

		await targetPage.close();

		await expect
			.poll(
				() =>
					optionsPage.evaluate(async (id) => {
						const [pending, debugging, recording] = await Promise.all([
							chrome.runtime.sendMessage({ action: 'getPendingInterceptions' }),
							chrome.runtime.sendMessage({ action: 'getDebuggingStatus' }),
							chrome.runtime.sendMessage({ action: 'getRecordingStatus', tabId: id }),
						]);
						return {
							pendingCount: Object.keys(pending?.pendingInterceptions ?? {}).length,
							isDebugging: debugging?.isDebugging === true,
							recordingActive: recording?.active === true,
						};
					}, tabId),
				{ timeout: 15_000 },
			)
			.toEqual({ pendingCount: 0, isDebugging: false, recordingActive: false });

		await expect(optionsPage.getByRole('button', { name: /iniciar análise/i })).toBeVisible({
			timeout: 10_000,
		});

		const sessions = await readSessions(optionsPage);
		expect(sessions.length).toBeGreaterThan(0);
		expect(sessions.every((session) => session.endedAt !== null)).toBe(true);
	} finally {
		await context.close();
	}
});

test('start → stop → start não duplica captura e volta a interceptar', async () => {
	const context = await launchExtensionContext();
	try {
		const extId = await getExtensionId(context);
		await seedRules(context, [
			baseRule({
				id: 'e2e-lifecycle-mock',
				name: 'Mock /api/echo',
				stage: 'response',
				matchers: [{ type: 'url', enabled: true, pattern: '/api/echo', isRegex: false }],
				actions: [
					{
						type: 'mock',
						enabled: true,
						status: 200,
						headers: { 'Content-Type': 'application/json' },
						body: '{"mocked":true}',
					},
				],
			}),
		]);

		const targetPage = await context.newPage();
		await targetPage.goto('http://localhost:3100/target.html');
		const optionsPage = await attachDebuggerToTarget(context, extId, targetPage);

		const first = await runFetch(targetPage, '/api/echo');
		expect(first.status).toBe(200);
		expect(JSON.parse(first.body ?? '{}')).toEqual({ mocked: true });

		await optionsPage.getByRole('button', { name: /parar análise/i }).click();
		await expect(optionsPage.getByRole('button', { name: /iniciar análise/i })).toBeVisible();

		// Com a interceptação parada, a request volta a bater no servidor real.
		const between = await runFetch(targetPage, '/api/echo');
		expect(between.status).toBe(200);
		const realBody = JSON.parse(between.body ?? '{}') as {
			mocked?: boolean;
			headers?: Record<string, string>;
		};
		expect(realBody.mocked).toBeUndefined();
		expect(realBody.headers).toBeDefined();

		await optionsPage.getByRole('button', { name: /iniciar análise/i }).click();
		await expect(optionsPage.getByRole('button', { name: /parar análise/i })).toBeVisible();

		const second = await runFetch(targetPage, '/api/echo');
		expect(second.status).toBe(200);
		expect(JSON.parse(second.body ?? '{}')).toEqual({ mocked: true });

		// O IndexedDB preserva requests das duas sessões (o cache em memória
		// `allRequests` é zerado no stop). Cada período ativo capturou a request
		// uma única vez; o fetch com a interceptação parada não passa pelo
		// background.
		await expect
			.poll(
				() =>
					optionsPage.evaluate(
						() =>
							new Promise<number>((resolve, reject) => {
								const req = indexedDB.open('debugger-extension-db');
								req.onerror = () => reject(req.error);
								req.onsuccess = () => {
									const db = req.result;
									const getAll = db.transaction('requests').objectStore('requests').getAll();
									getAll.onerror = () => reject(getAll.error);
									getAll.onsuccess = () => {
										const records = getAll.result as Array<{
											data?: { url?: string };
										}>;
										db.close();
										resolve(
											records.filter((record) => record.data?.url?.endsWith('/api/echo')).length,
										);
									};
								};
							}),
					),
				{ timeout: 10_000 },
			)
			.toBe(2);

		await optionsPage.getByRole('button', { name: /parar análise/i }).click();
		await expect(optionsPage.getByRole('button', { name: /iniciar análise/i })).toBeVisible();

		const sessions = await readSessions(optionsPage);
		expect(sessions).toHaveLength(2);
		expect(sessions.every((session) => session.endedAt !== null)).toBe(true);
	} finally {
		await context.close();
	}
});
