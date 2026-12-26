import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { SandboxHost } from '../sandboxHost';

// Cada iframe criado vira um sandbox falso controlado pelo teste: `received`
// guarda o que chegou nele, e `ready`/`reply` simulam as mensagens de volta.
interface FakeSandbox {
	iframe: HTMLIFrameElement;
	received: Array<{ id: string; script: string }>;
}

const sandboxes: FakeSandbox[] = [];
let host: SandboxHost;

const post = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data }));
const ready = () => post({ type: 'debug-buddy-sandbox-ready' });
const reply = (sandbox: FakeSandbox, index: number, output: unknown) =>
	post({ id: sandbox.received[index].id, ok: true, output });

beforeEach(() => {
	vi.useFakeTimers();
	sandboxes.length = 0;
	const createElement = document.createElement.bind(document);
	vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
		const el = createElement(tag);
		if (tag === 'iframe') {
			const sandbox: FakeSandbox = { iframe: el as HTMLIFrameElement, received: [] };
			Object.defineProperty(el, 'contentWindow', {
				value: { postMessage: (m: { id: string; script: string }) => sandbox.received.push(m) },
			});
			sandboxes.push(sandbox);
		}
		return el;
	}) as typeof document.createElement);
	host = new SandboxHost('about:blank');
});

afterEach(() => {
	host.dispose();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('SandboxHost', () => {
	test('só envia o script depois do sinal de pronto', async () => {
		const run = host.run('a', null, { timeoutMs: 100 });
		expect(sandboxes[0].received).toHaveLength(0);
		ready();
		reply(sandboxes[0], 0, 1);
		await expect(run).resolves.toEqual({ ok: true, output: 1 });
	});

	test('timeout descarta o sandbox travado e os próximos scripts rodam em um novo', async () => {
		const stuck = host.run('loop', null, { timeoutMs: 100 });
		const healthy = host.run('ok', null, { timeoutMs: 100 });
		ready();
		// Um por vez: enquanto o primeiro não termina, o segundo nem é enviado.
		expect(sandboxes[0].received.map((m) => m.script)).toEqual(['loop']);

		vi.advanceTimersByTime(100);
		await expect(stuck).resolves.toEqual({ ok: false, reason: 'timeout' });
		expect(sandboxes[0].iframe.isConnected).toBe(false);
		expect(sandboxes).toHaveLength(2);

		// O tempo na fila não conta contra o script que estava esperando.
		vi.advanceTimersByTime(99);
		ready();
		reply(sandboxes[1], 0, 'feito');
		await expect(healthy).resolves.toEqual({ ok: true, output: 'feito' });
	});

	test('cancelar um script em execução recria o sandbox sem esperar o timeout', async () => {
		const controller = new AbortController();
		const stuck = host.run('loop', null, { timeoutMs: 5000, signal: controller.signal });
		ready();
		controller.abort();
		await expect(stuck).resolves.toEqual({ ok: false, reason: 'aborted' });
		expect(sandboxes[0].iframe.isConnected).toBe(false);

		const next = host.run('ok', null, { timeoutMs: 5000 });
		ready();
		reply(sandboxes[1], 0, 2);
		await expect(next).resolves.toEqual({ ok: true, output: 2 });
	});

	test('cancelar antes do envio aproveita o sandbox que está carregando', async () => {
		const controller = new AbortController();
		const first = host.run('a', null, { timeoutMs: 5000, signal: controller.signal });
		controller.abort();
		await expect(first).resolves.toEqual({ ok: false, reason: 'aborted' });
		const second = host.run('b', null, { timeoutMs: 5000 });
		ready();
		expect(sandboxes).toHaveLength(1);
		expect(sandboxes[0].received.map((m) => m.script)).toEqual(['b']);
		reply(sandboxes[0], 0, null);
		await expect(second).resolves.toEqual({ ok: true, output: null });
	});

	test('sandbox que nunca fica pronto também termina em timeout', async () => {
		const run = host.run('a', null, { timeoutMs: 100 });
		vi.advanceTimersByTime(100);
		await expect(run).resolves.toEqual({ ok: false, reason: 'timeout' });
	});
});
