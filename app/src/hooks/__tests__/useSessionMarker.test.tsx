import { renderHook, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import type { ChromeEventMock } from '@/test/chromeEventMock';
import type { SessionMarker } from '@/types/sessionMarker';
import { useSessionMarker } from '../useSessionMarker';

describe('useSessionMarker', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('retorna marker zerado inicialmente e busca via getSessionMarker', async () => {
		const marker: SessionMarker = {
			sessionStartedAt: 1000,
			currentPageUrl: 'https://example.com',
			currentPageNavigatedAt: 1500,
		};
		(chrome.runtime.sendMessage as any).mockResolvedValueOnce({ sessionMarker: marker });

		const { result } = renderHook(() => useSessionMarker());

		expect(result.current).toEqual({
			sessionStartedAt: null,
			currentPageUrl: null,
			currentPageNavigatedAt: null,
		});

		await waitFor(() => {
			expect(result.current).toEqual(marker);
		});

		expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ action: 'getSessionMarker' });
	});

	it('atualiza quando sessionMarkerUpdated chega', async () => {
		const initial: SessionMarker = {
			sessionStartedAt: 1000,
			currentPageUrl: null,
			currentPageNavigatedAt: null,
		};
		(chrome.runtime.sendMessage as any).mockResolvedValueOnce({ sessionMarker: initial });
		const onMessage = chrome.runtime.onMessage as unknown as ChromeEventMock;

		const { result } = renderHook(() => useSessionMarker());
		await waitFor(() => expect(result.current).toEqual(initial));

		const updated: SessionMarker = {
			sessionStartedAt: 1000,
			currentPageUrl: 'https://test.com',
			currentPageNavigatedAt: 2000,
		};
		onMessage.emit({ action: 'sessionMarkerUpdated', sessionMarker: updated });

		await waitFor(() => expect(result.current).toEqual(updated));
	});

	it('mantém marker zerado quando getSessionMarker falha', async () => {
		(chrome.runtime.sendMessage as any).mockRejectedValueOnce(new Error('boom'));
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

		const { result } = renderHook(() => useSessionMarker());
		await waitFor(() => expect(errSpy).toHaveBeenCalled());

		expect(result.current).toEqual({
			sessionStartedAt: null,
			currentPageUrl: null,
			currentPageNavigatedAt: null,
		});

		errSpy.mockRestore();
	});

	it('unmount remove o listener de runtime.onMessage', async () => {
		(chrome.runtime.sendMessage as any).mockResolvedValueOnce({
			sessionMarker: {
				sessionStartedAt: 1000,
				currentPageUrl: null,
				currentPageNavigatedAt: null,
			},
		});
		const onMessage = chrome.runtime.onMessage as unknown as ChromeEventMock;

		const { unmount } = renderHook(() => useSessionMarker());
		expect(onMessage.listenerCount()).toBe(1);
		await Promise.resolve();

		unmount();

		expect(onMessage.listenerCount()).toBe(0);
	});
});
