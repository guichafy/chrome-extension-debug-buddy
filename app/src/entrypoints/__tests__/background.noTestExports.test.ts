import { beforeEach, describe, expect, test, vi } from 'vitest';
import { installBackgroundChromeStubs } from '@/test/backgroundChromeStubs';

describe('entrypoint background.ts — sem exports _test* e guarda de configuração', () => {
	beforeEach(() => {
		vi.resetModules();
		installBackgroundChromeStubs();
		(chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>).mockImplementation(
			async () => ({}),
		);
	});

	test('background.ts não expõe nenhum export _test*', async () => {
		const mod = await import('../background');
		const testExports = Object.keys(mod).filter((name) => name.startsWith('_test'));
		expect(testExports).toEqual([]);
	});

	test('debugLifecycle lança erro explícito quando usado sem configureDebugLifecycle', async () => {
		const { startDebugging } = await import('../debugLifecycle');
		await expect(startDebugging(1)).rejects.toThrow('debugLifecycle não configurado');
	});
});
