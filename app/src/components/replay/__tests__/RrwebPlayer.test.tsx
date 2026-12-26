import { render } from '@testing-library/react';
import { createRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RrwebPlayer, type RrwebPlayerHandle } from '../RrwebPlayer';
import type { RrwebEvent } from '@/lib/session/types';

// Mock rrweb-player — em jsdom o player tenta criar iframe + virar Canvas.
// Stub captura props e expõe métodos para asserts.
const playerMock = {
	goto: vi.fn(),
	getCurrentTime: vi.fn(() => 1234),
	play: vi.fn(),
	pause: vi.fn(),
	addEventListener: vi.fn(),
	$destroy: vi.fn(),
};
// Função regular (não arrow) para suportar `new RrwebPlayerLib(...)`.
// `vi.fn(function ...)` mantém spy de chamadas e retorna o stub do construtor.
vi.mock('rrweb-player', () => ({
	default: vi.fn(function PlayerStub() {
		return playerMock;
	}),
}));
vi.mock('rrweb-player/dist/style.css', () => ({}));

const minimalEvents: RrwebEvent[] = [
	{ type: 4, timestamp: 0, data: { href: 'https://example/', width: 1024, height: 768 } },
	{ type: 2, timestamp: 1, data: { node: {}, initialOffset: { left: 0, top: 0 } } },
];

beforeEach(() => {
	playerMock.goto.mockClear();
	playerMock.getCurrentTime.mockClear();
	playerMock.play.mockClear();
	playerMock.pause.mockClear();
	playerMock.addEventListener.mockClear();
	playerMock.$destroy.mockClear();
});

describe('RrwebPlayer', () => {
	it('monta sem crash com >=2 eventos', () => {
		const { container } = render(<RrwebPlayer events={minimalEvents} />);
		expect(container.querySelector('.rrweb-player-host')).toBeInTheDocument();
	});

	it('não monta player com <2 eventos', async () => {
		const RrwebPlayerLib = (await import('rrweb-player')).default as unknown as ReturnType<
			typeof vi.fn
		>;
		RrwebPlayerLib.mockClear();
		render(<RrwebPlayer events={[]} />);
		expect(RrwebPlayerLib).not.toHaveBeenCalled();
	});

	it('expõe goto/getCurrentTime via ref', () => {
		const ref = createRef<RrwebPlayerHandle>();
		render(<RrwebPlayer ref={ref} events={minimalEvents} />);
		ref.current?.goto(500);
		expect(playerMock.goto).toHaveBeenCalledWith(500);
		expect(ref.current?.getCurrentTime()).toBe(1234);
	});

	it('getCurrentTime retorna null quando player não montou (events < 2)', () => {
		const ref = createRef<RrwebPlayerHandle>();
		render(<RrwebPlayer ref={ref} events={[]} />);
		// player não foi montado → ref ainda existe mas playerRef interno é null
		expect(ref.current?.getCurrentTime()).toBeNull();
	});

	it('chama onTimeUpdate quando player emite ui-update-current-time', () => {
		const onTimeUpdate = vi.fn();
		render(<RrwebPlayer events={minimalEvents} onTimeUpdate={onTimeUpdate} />);
		const handler = playerMock.addEventListener.mock.calls.find(
			(c) => c[0] === 'ui-update-current-time',
		)?.[1];
		expect(handler).toBeDefined();
		handler?.({ payload: 750 });
		expect(onTimeUpdate).toHaveBeenCalledWith(750);
	});

	it('unmount destrói o player e limpa o host', () => {
		const { container, unmount } = render(
			<RrwebPlayer events={minimalEvents} width={640} height={360} />,
		);
		const host = container.querySelector('.rrweb-player-host');
		expect(playerMock.$destroy).not.toHaveBeenCalled();

		unmount();

		expect(playerMock.$destroy).toHaveBeenCalledTimes(1);
		expect(host?.innerHTML).toBe('');
	});

	it('resize acima do threshold destrói o player anterior antes de recriar', async () => {
		const RrwebPlayerLib = (await import('rrweb-player')).default as unknown as ReturnType<
			typeof vi.fn
		>;
		RrwebPlayerLib.mockClear();
		const { rerender } = render(<RrwebPlayer events={minimalEvents} width={640} height={360} />);
		expect(RrwebPlayerLib).toHaveBeenCalledTimes(1);

		rerender(<RrwebPlayer events={minimalEvents} width={800} height={450} />);

		expect(playerMock.$destroy).toHaveBeenCalledTimes(1);
		expect(RrwebPlayerLib).toHaveBeenCalledTimes(2);
	});

	it('unmount desconecta o ResizeObserver e remove o listener de resize', () => {
		const disconnect = vi.fn();
		const OriginalResizeObserver = globalThis.ResizeObserver;
		globalThis.ResizeObserver = class {
			observe = vi.fn();
			unobserve = vi.fn();
			disconnect = disconnect;
		} as unknown as typeof ResizeObserver;
		const removeEventListenerSpy = vi.spyOn(window, 'removeEventListener');
		try {
			const { unmount } = render(<RrwebPlayer events={minimalEvents} />);

			unmount();

			expect(disconnect).toHaveBeenCalledTimes(1);
			expect(removeEventListenerSpy).toHaveBeenCalledWith('resize', expect.any(Function));
		} finally {
			globalThis.ResizeObserver = OriginalResizeObserver;
			removeEventListenerSpy.mockRestore();
		}
	});
});
