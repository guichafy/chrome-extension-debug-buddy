import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChromeEventMock } from '@/test/chromeEventMock';
import { useDebugging } from '../useDebugging';

let onMessageMock: ReturnType<typeof createChromeEventMock>;
let sendMessageMock: ReturnType<typeof vi.fn>;
let storageGetMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
	onMessageMock = createChromeEventMock();
	sendMessageMock = vi.fn(async () => ({ isDebugging: false }));
	storageGetMock = vi.fn(async () => ({}));
	(globalThis as unknown as { chrome: unknown }).chrome = {
		runtime: {
			sendMessage: sendMessageMock,
			onMessage: onMessageMock,
		},
		storage: {
			local: { get: storageGetMock },
		},
	};
});

afterEach(() => {
	vi.useRealTimers();
});

describe('useDebugging', () => {
	it('unmount limpa o interval de status e remove o listener de runtime.onMessage', async () => {
		vi.useFakeTimers();
		const { unmount } = renderHook(() => useDebugging());
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(vi.getTimerCount()).toBe(1);
		expect(onMessageMock.listenerCount()).toBe(1);

		unmount();

		expect(vi.getTimerCount()).toBe(0);
		expect(onMessageMock.listenerCount()).toBe(0);
	});
});
