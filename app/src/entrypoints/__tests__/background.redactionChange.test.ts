import { describe, expect, test, vi } from 'vitest';
import { DEFAULT_REDACTION_CONFIG } from '@/lib/session/privacy/defaults';
import type { RedactionConfig } from '@/lib/session/types';
import { bootBackground } from '@/test/cdpHarness';

const change = async (changes: Partial<RedactionConfig>) => {
	const bg = await bootBackground({});
	const sendToTab = vi.mocked(chrome.tabs.sendMessage);
	sendToTab.mockClear();
	const config = { ...DEFAULT_REDACTION_CONFIG, ...changes };
	expect(await bg.send({ action: 'setPrivacyConfig', config })).toEqual({ ok: true });
	const session = (await bg.session())!;
	return { session, tabMessages: sendToTab.mock.calls.map(([, message]) => message) };
};

describe('mudança de privacidade durante a gravação', () => {
	test('fica registrada na sessão', async () => {
		const { session, tabMessages } = await change({ enabled: false });
		expect(session.captureRedaction?.map((config) => config.enabled)).toEqual([true, false]);
		expect(tabMessages).toEqual([]);
	});

	test('de máscara visual reinicia o rrweb com a nova máscara', async () => {
		const { session, tabMessages } = await change({ rrwebMaskAllInputs: true });
		expect(tabMessages).toEqual([
			{ action: '__rrweb_stop' },
			expect.objectContaining({
				action: '__rrweb_start',
				sessionId: session.id,
				maskAllInputs: true,
			}),
		]);
	});

	test('de retenção não conta como mudança da captura', async () => {
		const { session } = await change({ autoPurgeEnabled: true, autoPurgeRetentionDays: 7 });
		expect(session.captureRedaction).toHaveLength(1);
	});
});
