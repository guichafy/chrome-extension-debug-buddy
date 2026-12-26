import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useIsMobile } from '../use-mobile';

const originalInnerWidth = window.innerWidth;

afterEach(() => {
	window.innerWidth = originalInnerWidth;
	vi.restoreAllMocks();
});

describe('useIsMobile', () => {
	it('remove o listener de resize no unmount', () => {
		const removeSpy = vi.spyOn(window, 'removeEventListener');
		const { unmount } = renderHook(() => useIsMobile());

		expect(removeSpy).not.toHaveBeenCalledWith('resize', expect.any(Function));

		unmount();

		expect(removeSpy).toHaveBeenCalledWith('resize', expect.any(Function));
	});

	it('atualiza quando a janela muda de largura', () => {
		window.innerWidth = 500;
		const { result } = renderHook(() => useIsMobile());
		expect(result.current).toBe(true);

		act(() => {
			window.innerWidth = 1024;
			window.dispatchEvent(new Event('resize'));
		});

		expect(result.current).toBe(false);
	});
});
