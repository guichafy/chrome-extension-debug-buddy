// Dono do iframe `sandbox.html`, que executa o JavaScript do usuário. Usado pelo
// offscreen document (regras em produção) e pelo editor (preview) — por isso não
// importa `@/i18n`: devolve o motivo da falha e quem chama monta o texto.
//
// O sandbox é uma thread só: um `while (true)` nunca devolve o controle e não há
// como interrompê-lo por dentro. Executar um script por vez identifica qual
// travou, e descartar o iframe é a única forma de recuperar o sandbox.

export type SandboxFailure =
	| { ok: false; reason: 'script'; error: string }
	| { ok: false; reason: 'timeout' | 'notReady' | 'aborted' };

export type SandboxResult = { ok: true; output: unknown } | SandboxFailure;

export interface SandboxRunOptions {
	timeoutMs: number;
	/** Abandona a execução; se ela já estiver rodando, o sandbox é recriado. */
	signal?: AbortSignal;
}

interface Job {
	id: string;
	script: string;
	response: unknown;
	timeoutMs: number;
	settle: (result: SandboxResult) => void;
}

interface RunningJob extends Job {
	sent: boolean;
	timer: ReturnType<typeof setTimeout>;
}

const READY_SIGNAL = 'debug-buddy-sandbox-ready';

export class SandboxHost {
	private iframe: HTMLIFrameElement | null = null;
	private ready = false;
	private readonly queue: Job[] = [];
	private current: RunningJob | null = null;

	constructor(private readonly url: string) {
		window.addEventListener('message', this.handleMessage);
	}

	run(script: string, response: unknown, options: SandboxRunOptions): Promise<SandboxResult> {
		const { signal, timeoutMs } = options;
		if (signal?.aborted) return Promise.resolve({ ok: false, reason: 'aborted' });
		return new Promise((resolve) => {
			const id = crypto.randomUUID();
			const abort = () => this.abort(id);
			signal?.addEventListener('abort', abort, { once: true });
			this.queue.push({
				id,
				script,
				response,
				timeoutMs,
				settle: (result) => {
					signal?.removeEventListener('abort', abort);
					resolve(result);
				},
			});
			this.runNext();
		});
	}

	dispose(): void {
		window.removeEventListener('message', this.handleMessage);
		this.discardIframe();
		const jobs = this.current ? [this.current, ...this.queue] : [...this.queue];
		if (this.current) clearTimeout(this.current.timer);
		this.current = null;
		this.queue.length = 0;
		for (const job of jobs) job.settle({ ok: false, reason: 'aborted' });
	}

	private runNext(): void {
		if (this.current) return;
		const job = this.queue.shift();
		if (!job) return;
		this.current = {
			...job,
			sent: false,
			timer: setTimeout(() => {
				this.discardIframe();
				this.finish({ ok: false, reason: 'timeout' });
			}, job.timeoutMs),
		};
		this.ensureIframe();
		if (this.ready) this.send();
	}

	private send(): void {
		const job = this.current;
		if (!job || job.sent) return;
		const target = this.iframe?.contentWindow;
		if (!target) {
			this.discardIframe();
			this.finish({ ok: false, reason: 'notReady' });
			return;
		}
		job.sent = true;
		// O sandbox tem origem opaca: só '*' alcança a janela dele.
		target.postMessage({ id: job.id, script: job.script, response: job.response }, '*');
	}

	private finish(result: SandboxResult): void {
		const job = this.current;
		if (!job) return;
		clearTimeout(job.timer);
		this.current = null;
		job.settle(result);
		this.runNext();
	}

	private abort(id: string): void {
		const queuedIndex = this.queue.findIndex((job) => job.id === id);
		if (queuedIndex >= 0) {
			const [job] = this.queue.splice(queuedIndex, 1);
			job.settle({ ok: false, reason: 'aborted' });
			return;
		}
		if (this.current?.id !== id) return;
		if (this.current.sent) this.discardIframe();
		this.finish({ ok: false, reason: 'aborted' });
	}

	private ensureIframe(): void {
		if (this.iframe) return;
		const iframe = document.createElement('iframe');
		iframe.src = this.url;
		iframe.setAttribute('aria-hidden', 'true');
		iframe.title = 'debug-buddy-transform-sandbox';
		iframe.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden;';
		document.body.appendChild(iframe);
		this.iframe = iframe;
	}

	private discardIframe(): void {
		this.iframe?.remove();
		this.iframe = null;
		this.ready = false;
	}

	private readonly handleMessage = (event: MessageEvent): void => {
		const data = event.data as Record<string, unknown> | null | undefined;
		if (!data || typeof data !== 'object') return;
		if (data.type === READY_SIGNAL) {
			if (!this.iframe) return;
			this.ready = true;
			this.send();
			return;
		}
		if (!this.current || data.id !== this.current.id) return;
		if (data.ok === true) {
			this.finish({ ok: true, output: data.output });
		} else {
			this.finish({ ok: false, reason: 'script', error: String(data.error) });
		}
	};
}
