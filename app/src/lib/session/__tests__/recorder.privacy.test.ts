import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_REDACTION_CONFIG } from '../privacy/defaults';
import { recorder } from '../recorder';
import { _resetForTests, sessionStore } from '../storage';

describe('recorder — redação em vigor na captura', () => {
	let chromeStore: Map<string, unknown>;

	beforeEach(async () => {
		_resetForTests();
		await sessionStore.clear();
		recorder._resetLimitsForTests();
		chromeStore = new Map<string, unknown>([['privacyConfig', DEFAULT_REDACTION_CONFIG]]);
		(globalThis as unknown as { chrome: typeof chrome }).chrome = {
			...(globalThis as unknown as { chrome: typeof chrome }).chrome,
			storage: {
				...(globalThis as unknown as { chrome: typeof chrome }).chrome?.storage,
				local: {
					get: vi.fn(async (k: string | string[]) => {
						const keys = Array.isArray(k) ? k : [k];
						const result: Record<string, unknown> = {};
						for (const key of keys) {
							if (chromeStore.has(key)) result[key] = chromeStore.get(key);
						}
						return result;
					}),
					set: vi.fn(async (kv: Record<string, unknown>) => {
						for (const [key, val] of Object.entries(kv)) chromeStore.set(key, val);
					}),
				} as unknown as typeof chrome.storage.local,
			} as typeof chrome.storage,
		};
	});

	afterEach(() => {
		recorder._resetLimitsForTests();
	});

	const start = () =>
		recorder.startSession({
			tabId: 1,
			initialUrl: 'http://e/',
			userAgent: 'jsdom',
			viewportSize: { w: 1, h: 1 },
			canvasCaptureEnabled: false,
		});

	it('registra a redação do início da gravação, não a do encerramento', async () => {
		chromeStore.set('privacyConfig', { ...DEFAULT_REDACTION_CONFIG, enabled: false });
		const id = await start();
		chromeStore.set('privacyConfig', DEFAULT_REDACTION_CONFIG);
		await recorder.stopSession(id);

		const saved = await sessionStore.get(id);
		expect(saved?.captureRedaction?.map((config) => config.enabled)).toEqual([false]);
		expect(saved?.redactionApplied).toBeUndefined();
	});

	it('acrescenta as mudanças feitas durante a gravação, sem os padrões', async () => {
		const id = await start();
		await recorder.addRedactionChange(id, { ...DEFAULT_REDACTION_CONFIG, enabled: false });
		await recorder.stopSession(id);
		await recorder.addRedactionChange(id, DEFAULT_REDACTION_CONFIG);

		const saved = await sessionStore.get(id);
		expect(saved?.captureRedaction?.map((config) => config.enabled)).toEqual([true, false]);
		expect(saved?.captureRedaction?.[0].headerKeys).toContain('authorization');
		expect(saved?.captureRedaction?.[0].headerRegex[0]).toMatch(/^<\d+ regex/);
	});
});
