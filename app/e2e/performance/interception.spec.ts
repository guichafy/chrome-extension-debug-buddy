import { performanceEnvironment } from './environment';
import { distribution, stopTracingSafely } from './measurements';
import { writeFile } from 'node:fs/promises';
import { expect, test, type Page, type TestInfo, type Worker } from '@playwright/test';
import type { Session } from '../../src/lib/session/types';
import type { InterceptedResponse } from '../../src/types/intercepted';
import type { Message, MessageResponse } from '../../src/types/messages';
import { getExtensionId, launchExtensionContext } from '../helpers/extension';
import { startRecordingFixture } from './recordingFixture';
import {
	createRecordingSampler,
	installRecordingTelemetry,
	sampleRecordingTelemetry,
	watchRecordingErrors,
} from './recordingTelemetry';

const REQUEST_PATH = '/recording-payload';
const CYCLES = 10;
const REQUESTS_PER_CYCLE = 4;
const HEAP_GROWTH_BUDGET_BYTES = 5 * 1024 * 1024;
const START_BUDGET_P95_MS = 1_000;
const STOP_BUDGET_P95_MS = 5_000;
const ADDED_OVERHEAD_BUDGET_P95_MS = 150;

async function send(page: Page, message: Message): Promise<MessageResponse> {
	const result = await page.evaluate((value) => chrome.runtime.sendMessage(value), message);
	if (!result || result.error || result.success === false || result.ok === false) {
		throw new Error(`Mensagem ${message.action} falhou: ${JSON.stringify(result)}`);
	}
	return result;
}

async function readStore<T>(page: Page, store: 'sessions' | 'requests'): Promise<T[]> {
	return page.evaluate(
		(name) =>
			new Promise<T[]>((resolve, reject) => {
				const open = indexedDB.open('debugger-extension-db');
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const request = db.transaction(name).objectStore(name).getAll();
					request.onerror = () => {
						db.close();
						reject(request.error);
					};
					request.onsuccess = () => {
						db.close();
						resolve(request.result);
					};
				};
			}),
		store,
	);
}

function workloadRequests(requests: Record<string, InterceptedResponse>) {
	return Object.fromEntries(
		Object.entries(requests).filter(
			([, request]) => new URL(request.url).pathname === REQUEST_PATH,
		),
	);
}

async function measureRequests(page: Page, sequences: number[]): Promise<number[]> {
	return page.evaluate(async (ids) => {
		const durations: number[] = [];
		for (const seq of ids) {
			const started = performance.now();
			const response = await fetch(`/recording-payload?seq=${seq}`, {
				cache: 'no-store',
				signal: AbortSignal.timeout(15_000),
			});
			if (!response.ok) throw new Error(`HTTP ${response.status} para ${seq}`);
			const payload = await response.json();
			if (payload.seq !== seq) throw new Error(`Resposta divergente: ${seq}/${payload.seq}`);
			durations.push(performance.now() - started);
		}
		return durations;
	}, sequences);
}

async function runInterceptionCycles(testInfo: TestInfo) {
	const fixture = await startRecordingFixture();
	const context = await launchExtensionContext();
	context.setDefaultTimeout(15_000);
	const diagnostics = watchRecordingErrors(context);
	const evidence: Record<string, unknown> = {
		environment: performanceEnvironment(context),
		cycles: CYCLES,
		requestsPerCycle: REQUESTS_PER_CYCLE,
		notes: [
			'Latência adicionada compara o mesmo endpoint (20ms de servidor) com debugger desligado e ligado, sem regras (pass-through nos dois stages).',
			'Heap pós-GC usa HeapProfiler.collectGarbage no target e no service worker antes de Runtime.getHeapUsage.',
			'startMs cobre startDebugging (attach + enable + auto-start da gravação); stopMs cobre stopDebugging (release + disable + stopSession + detach).',
		],
	};
	let worker: Worker | undefined;
	let sampler: Awaited<ReturnType<typeof createRecordingSampler>> | undefined;
	try {
		await context.tracing.start({ screenshots: true, snapshots: false });
		const extensionId = await getExtensionId(context);
		worker = context.serviceWorkers()[0];
		await installRecordingTelemetry(worker);
		const target = await context.newPage();
		await target.goto(`${fixture.origin}/recording-target.html`);
		const ui = await context.newPage();
		await ui.goto(`chrome-extension://${extensionId}/options.html`);
		const tabId = await worker.evaluate(async (url) => {
			const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === url);
			if (tab?.id === undefined) throw new Error(`Aba não encontrada: ${url}`);
			return tab.id;
		}, target.url());
		await send(ui, {
			action: 'setTargetTab',
			tabId,
			tabUrl: target.url(),
			tabTitle: 'Recording performance target',
		});
		sampler = await createRecordingSampler(context, target, ui, worker.url());

		// Warm-up + baseline sem debugger anexado.
		await measureRequests(target, [0]);
		const baselineLatency = await measureRequests(target, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		const heapSamples = [await sampler.sampleAfterGc('baseline')];

		const startMs: number[] = [];
		const stopMs: number[] = [];
		const interceptedLatency: number[] = [];
		let sequence = 1000;

		for (let cycle = 0; cycle < CYCLES; cycle++) {
			const startStartedAt = performance.now();
			await send(ui, { action: 'startDebugging', tabId });
			startMs.push(performance.now() - startStartedAt);

			const active = await send(ui, { action: 'getActiveSession', tabId });
			if (!active.session) throw new Error(`Ciclo ${cycle}: startDebugging não abriu sessão`);

			const ids = Array.from({ length: REQUESTS_PER_CYCLE }, () => sequence++);
			interceptedLatency.push(...(await measureRequests(target, ids)));

			await expect
				.poll(
					async () => {
						const response = await send(ui, { action: 'getAllRequests' });
						if (!response.allRequests) throw new Error('getAllRequests sem dados');
						return Object.keys(workloadRequests(response.allRequests)).length;
					},
					{ timeout: 10_000, intervals: [50, 100, 250] },
				)
				.toBe(REQUESTS_PER_CYCLE);

			const stopStartedAt = performance.now();
			await send(ui, { action: 'stopDebugging' });
			stopMs.push(performance.now() - stopStartedAt);

			expect((await send(ui, { action: 'getPendingResponses' })).pendingResponses).toEqual({});
			expect((await send(ui, { action: 'getPendingInterceptions' })).pendingInterceptions).toEqual(
				{},
			);
			expect((await send(ui, { action: 'getDebuggingStatus' })).isDebugging).toBe(false);
			expect((await send(ui, { action: 'getRecordingStatus', tabId })).active).toBe(false);

			heapSamples.push(await sampler.sampleAfterGc(`cycle-${cycle}`));
		}

		const sessions = await readStore<Session>(ui, 'sessions');
		expect(sessions).toHaveLength(CYCLES);
		expect(sessions.every((session) => session.endedAt !== null)).toBe(true);
		const persisted = await readStore<{ id: string; data: InterceptedResponse }>(ui, 'requests');
		expect(
			persisted.filter((row) => new URL(row.data.url).pathname === REQUEST_PATH),
			'cada request capturada exatamente uma vez por ciclo',
		).toHaveLength(CYCLES * REQUESTS_PER_CYCLE);

		const startStats = distribution(startMs);
		const stopStats = distribution(stopMs);
		const baselineStats = distribution(baselineLatency);
		const interceptedStats = distribution(interceptedLatency);
		const addedOverheadP95Ms = interceptedStats.p95 - baselineStats.p95;

		const firstHeap = heapSamples[0].serviceWorkerHeap as { usedSize: number };
		const lastHeap = heapSamples[heapSamples.length - 1].serviceWorkerHeap as {
			usedSize: number;
		};
		const swHeapGrowthBytes = lastHeap.usedSize - firstHeap.usedSize;

		evidence.baselineLatency = { samples: baselineLatency, stats: baselineStats };
		evidence.interceptedLatency = { samples: interceptedLatency, stats: interceptedStats };
		evidence.addedOverheadP95Ms = addedOverheadP95Ms;
		evidence.startDebugging = { samples: startMs, stats: startStats };
		evidence.stopDebugging = { samples: stopMs, stats: stopStats };
		evidence.heapSamples = heapSamples;
		evidence.swHeapGrowthBytes = swHeapGrowthBytes;
		evidence.budgets = {
			startP95Ms: START_BUDGET_P95_MS,
			stopP95Ms: STOP_BUDGET_P95_MS,
			addedOverheadP95Ms: ADDED_OVERHEAD_BUDGET_P95_MS,
			swHeapGrowthBytes: HEAP_GROWTH_BUDGET_BYTES,
		};

		expect(startStats.p95, 'startDebugging p95').toBeLessThan(START_BUDGET_P95_MS);
		expect(stopStats.p95, 'stopDebugging p95').toBeLessThan(STOP_BUDGET_P95_MS);
		expect(
			addedOverheadP95Ms,
			'overhead p95 adicionado pela interceptação (debugger on vs off)',
		).toBeLessThan(ADDED_OVERHEAD_BUDGET_P95_MS);
		expect(
			swHeapGrowthBytes,
			'crescimento de heap do service worker pós-GC entre ciclos',
		).toBeLessThan(HEAP_GROWTH_BUDGET_BYTES);

		const telemetry = await sampleRecordingTelemetry(worker);
		evidence.telemetry = telemetry;
		expect(telemetry.errors).toEqual([]);
		expect(diagnostics.filter((entry) => entry.type === 'uncaught')).toEqual([]);
	} finally {
		evidence.diagnostics = diagnostics;
		if (sampler) {
			try {
				await sampler.close();
			} catch (error) {
				evidence.samplerCloseError = String(error);
			}
		}
		if (worker) {
			try {
				evidence.telemetry = await sampleRecordingTelemetry(worker);
			} catch (error) {
				evidence.telemetryReadError = String(error);
			}
		}
		try {
			const evidencePath = testInfo.outputPath('interception-evidence.json');
			await writeFile(evidencePath, JSON.stringify(evidence, null, 2));
			await testInfo.attach('interception-evidence', {
				path: evidencePath,
				contentType: 'application/json',
			});
			await stopTracingSafely(context, testInfo.outputPath('interception-first-run-trace.zip'));
		} finally {
			try {
				await context.close();
			} finally {
				await fixture.close();
			}
		}
	}
}

test('ciclos reais de interceptação: attach/detach, latência e heap pós-GC', async ({
	browserName: _browserName,
}, testInfo) => {
	test.setTimeout(180_000);
	await runInterceptionCycles(testInfo);
});
