// Gera os assets da listagem na Chrome Web Store em `docs/store/` a partir das
// screenshots reais em pt-BR (`docs/images/`) e em inglês
// (`app/.playwright/docs-en/`), produzidas por `screenshots.spec.ts` (que roda
// antes — mesmo worker, ordem alfabética). Rodar com `npm run docs:screenshots`.
//
// Requisitos da loja (developer.chrome.com/docs/webstore/images):
// - ícone 128x128 com arte de 96x96 e 16px de margem transparente;
// - screenshots 1280x800, cantos retos, sem padding (até 5, localizáveis);
// - small promo tile 440x280 e marquee 1400x560 (não localizáveis).
// Screenshots e tiles saem em JPEG para não carregar canal alfa.

import { type Browser, chromium, test } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../../..');
const PT_IMAGES_DIR = path.join(ROOT, 'docs/images');
const EN_IMAGES_DIR = path.join(ROOT, 'app/.playwright/docs-en');
const STORE_DIR = path.join(ROOT, 'docs/store');
const LOGO_SVG = path.join(ROOT, 'app/images/logo.svg');
const LOGO_MARK_SVG = path.join(ROOT, 'app/images/logo-mark.svg');

const FONT = `system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`;
const MONO = `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;

// Paleta enterprise derivada diretamente de `app/src/styles/globals.css`.
const SURFACE_DARK = '#0c1016';
const SURFACE_CARD = '#15191f';
const BORDER = '#333c47';
const PRIMARY = '#8cbcff';
const SUCCESS = '#69c5a0';
const FOREGROUND = '#eef3f9';
const MUTED = '#a4b0bf';

type Locale = 'en' | 'pt_BR';

interface Shot {
	image: string;
	eyebrow: Record<Locale, string>;
	title: Record<Locale, string>;
	subtitle: Record<Locale, string>;
}

const SHOTS: Shot[] = [
	{
		image: 'command-center',
		eyebrow: {
			en: 'COMMAND CENTER',
			pt_BR: 'COMMAND CENTER',
		},
		title: {
			en: 'Inspect and control every request',
			pt_BR: 'Inspecione e controle cada requisição',
		},
		subtitle: {
			en: 'Mocked, delayed, blocked, and rewritten HTTP traffic side by side with live calls.',
			pt_BR: 'Chamadas mockadas, atrasadas, bloqueadas e reescritas ao lado do tráfego real.',
		},
	},
	{
		image: 'rules-lab',
		eyebrow: {
			en: 'RULES LAB',
			pt_BR: 'RULES LAB',
		},
		title: {
			en: 'Simulate API failures on demand',
			pt_BR: 'Simule falhas de API sob demanda',
		},
		subtitle: {
			en: 'Mock, block, delay, or transform responses in priority order — no backend changes.',
			pt_BR: 'Mock, bloqueio, atraso ou transformação por prioridade — sem mexer no backend.',
		},
	},
	{
		image: 'pending-breakpoint',
		eyebrow: {
			en: 'LIVE BREAKPOINTS',
			pt_BR: 'BREAKPOINTS AO VIVO',
		},
		title: {
			en: 'Pause requests in flight and decide',
			pt_BR: 'Pause requisições no voo e decida',
		},
		subtitle: {
			en: 'Approve, edit status, headers, and body, or turn any paused call into a reusable mock.',
			pt_BR: 'Aprove, edite status, headers e corpo, ou transforme a chamada pausada em mock.',
		},
	},
	{
		image: 'rule-editor',
		eyebrow: {
			en: 'DUAL-STAGE CHAINS',
			pt_BR: 'CHAINS POR STAGE',
		},
		title: {
			en: 'Chain actions across request and response',
			pt_BR: 'Encadeie ações em request e response',
		},
		subtitle: {
			en: 'Modify headers and payloads before dispatch, or transform data after the server replies.',
			pt_BR: 'Altere headers e payloads antes do envio ou transforme dados depois da resposta.',
		},
	},
	{
		image: 'session-replay',
		eyebrow: {
			en: 'SESSION REPLAY',
			pt_BR: 'SESSION REPLAY',
		},
		title: {
			en: 'Replay every bug with full network context',
			pt_BR: 'Reveja cada bug com contexto completo',
		},
		subtitle: {
			en: 'DOM playback synced with network, console, and navigation timelines — stored 100% locally.',
			pt_BR:
				'Gravação da tela sincronizada com rede, console e navegações — salvo 100% localmente.',
		},
	},
];

async function pngDataUri(file: string): Promise<string> {
	const buf = await readFile(file);
	return `data:image/png;base64,${buf.toString('base64')}`;
}

async function svgDataUri(file: string): Promise<string> {
	const buf = await readFile(file);
	return `data:image/svg+xml;base64,${buf.toString('base64')}`;
}

async function render(
	browser: Browser,
	html: string,
	size: { width: number; height: number },
	file: string,
	type: 'jpeg' | 'png',
): Promise<void> {
	const page = await browser.newPage({ viewport: size, deviceScaleFactor: 1 });
	await page.setContent(html);
	await page.evaluate(() => document.fonts.ready);
	await page.screenshot({
		path: file,
		type,
		...(type === 'jpeg' ? { quality: 94 } : { omitBackground: true }),
	});
	await page.close();
}

const ENTERPRISE_BACKDROP = `
	background-color: ${SURFACE_DARK};
	background-image:
		radial-gradient(68% 58% at 14% 0%, rgba(140, 188, 255, 0.16) 0%, rgba(140, 188, 255, 0) 70%),
		radial-gradient(50% 48% at 90% 100%, rgba(105, 197, 160, 0.08) 0%, rgba(105, 197, 160, 0) 70%),
		linear-gradient(160deg, #111722 0%, #0d1118 52%, #090c11 100%);
`;

const GRID_LAYER = `
	<div style="position:absolute;inset:0;pointer-events:none;
		background-image:
			linear-gradient(to right, rgba(140, 188, 255, 0.045) 1px, transparent 1px),
			linear-gradient(to bottom, rgba(140, 188, 255, 0.045) 1px, transparent 1px);
		background-size:36px 36px;
		mask-image:radial-gradient(ellipse 85% 75% at 50% 20%, rgba(0,0,0,0.85) 0%, transparent 100%);
		-webkit-mask-image:radial-gradient(ellipse 85% 75% at 50% 20%, rgba(0,0,0,0.85) 0%, transparent 100%);">
	</div>
`;

const shell = (body: string) => `<!doctype html><html><head><meta charset="utf-8">
<style>
	* { margin: 0; padding: 0; box-sizing: border-box; }
	html, body { width: 100%; height: 100%; }
	body {
		${ENTERPRISE_BACKDROP}
		font-family: ${FONT};
		color: ${FOREGROUND};
		overflow: hidden;
		position: relative;
		-webkit-font-smoothing: antialiased;
	}
</style></head><body>${GRID_LAYER}${body}</body></html>`;

function screenshotHtml(shot: Shot, locale: Locale, ui: string, logo: string): string {
	return shell(`
	<div style="position:absolute;left:128px;top:28px;right:128px;display:flex;align-items:flex-start;justify-content:space-between;gap:24px">
		<div style="display:flex;flex-direction:column;gap:7px;max-width:830px">
			<div style="display:inline-flex;align-items:center;gap:8px;align-self:flex-start;
				padding:4px 10px;border-radius:999px;
				background:rgba(36, 58, 84, 0.55);border:1px solid rgba(140, 188, 255, 0.28);
				font-family:${MONO};font-size:11px;font-weight:600;letter-spacing:0.08em;color:${PRIMARY}">
				<span style="width:6px;height:6px;border-radius:999px;background:${SUCCESS};display:inline-block"></span>
				${shot.eyebrow[locale]}
			</div>
			<div style="font-size:32px;font-weight:700;letter-spacing:-0.025em;line-height:1.12;color:${FOREGROUND}">
				${shot.title[locale]}
			</div>
			<div style="font-size:16px;line-height:1.35;color:${MUTED}">
				${shot.subtitle[locale]}
			</div>
		</div>
		<div style="display:flex;align-items:center;gap:10px;padding:8px 14px;border-radius:10px;
			background:rgba(21, 25, 31, 0.85);border:1px solid ${BORDER};flex-shrink:0;margin-top:4px">
			<img src="${logo}" style="width:24px;height:24px;display:block">
			<span style="font-size:15px;font-weight:600;letter-spacing:-0.02em;color:${FOREGROUND}">Debug Buddy</span>
		</div>
	</div>

	<div style="position:absolute;left:128px;top:144px;width:1024px;height:640px;border-radius:12px;overflow:hidden;
		border:1px solid rgba(140, 188, 255, 0.26);
		background:${SURFACE_CARD};
		box-shadow:0 32px 80px rgba(0, 0, 0, 0.68), 0 8px 24px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(12, 16, 22, 0.9)">
		<img src="${ui}" style="width:1024px;height:640px;display:block">
	</div>`);
}

function smallTileHtml(logo: string): string {
	return shell(`
	<div style="position:relative;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;text-align:center">
		<div style="position:relative;display:flex;align-items:center;justify-content:center">
			<div style="position:absolute;width:120px;height:120px;border-radius:999px;
				background:radial-gradient(circle, rgba(140, 188, 255, 0.22) 0%, rgba(140, 188, 255, 0) 70%)"></div>
			<img src="${logo}" style="position:relative;width:88px;height:88px;display:block;
				filter:drop-shadow(0 12px 24px rgba(0, 0, 0, 0.45))">
		</div>
		<div style="font-size:32px;font-weight:700;letter-spacing:-0.03em;line-height:1;color:${FOREGROUND}">
			Debug Buddy
		</div>
		<div style="display:inline-flex;align-items:center;gap:8px;padding:6px 14px;border-radius:999px;
			background:rgba(36, 58, 84, 0.55);border:1px solid rgba(140, 188, 255, 0.30);
			font-family:${MONO};font-size:12px;font-weight:600;letter-spacing:0.03em;color:${PRIMARY}">
			<span style="width:6px;height:6px;border-radius:999px;background:${SUCCESS};display:inline-block"></span>
			Mock · Breakpoint · Replay
		</div>
	</div>`);
}

function marqueeHtml(logo: string, ui: string): string {
	const chip = (label: string) =>
		`<span style="display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:8px;
			background:rgba(28, 33, 41, 0.9);border:1px solid ${BORDER};
			font-size:13px;font-weight:500;color:#d6e1ee">
			<span style="width:5px;height:5px;border-radius:999px;background:${PRIMARY};display:inline-block"></span>
			${label}
		</span>`;

	return shell(`
	<div style="position:absolute;left:72px;top:0;bottom:0;width:536px;display:flex;flex-direction:column;justify-content:center;gap:22px">
		<div style="display:flex;align-items:center;gap:18px">
			<img src="${logo}" style="width:68px;height:68px;display:block;
				filter:drop-shadow(0 12px 28px rgba(0, 0, 0, 0.5))">
			<div style="display:flex;flex-direction:column;gap:4px">
				<div style="display:inline-flex;align-items:center;gap:7px;font-family:${MONO};
					font-size:11.5px;font-weight:600;letter-spacing:0.1em;color:${PRIMARY}">
					<span style="width:6px;height:6px;border-radius:999px;background:${SUCCESS};display:inline-block"></span>
					HTTP INTERCEPTION &amp; REPLAY
				</div>
				<div style="font-size:44px;font-weight:750;letter-spacing:-0.03em;line-height:1.04;color:${FOREGROUND}">
					Debug Buddy
				</div>
			</div>
		</div>

		<div style="font-size:22px;line-height:1.4;font-weight:450;color:#ced9e6">
			Mock, block, delay, and pause HTTP traffic to troubleshoot API failures directly in Chrome.
		</div>

		<div style="display:flex;flex-wrap:nowrap;gap:10px">
			${chip('Dual-Stage Rules')}
			${chip('Live Breakpoints')}
			${chip('Session Replay')}
		</div>

		<div style="font-family:${MONO};font-size:13px;color:${MUTED};letter-spacing:0.01em">
			No backend changes · No external proxy · 100% local
		</div>
	</div>

	<div style="position:absolute;left:656px;top:32px;width:794px;height:496px;border-radius:14px;overflow:hidden;
		border:1px solid rgba(140, 188, 255, 0.28);
		background:${SURFACE_CARD};
		box-shadow:0 36px 90px rgba(0, 0, 0, 0.7), 0 10px 28px rgba(0, 0, 0, 0.45)">
		<img src="${ui}" style="width:794px;height:496px;display:block;object-fit:cover;object-position:left top">
	</div>`);
}

function storeIconHtml(logo: string): string {
	return `<!doctype html><html><head><style>
	* { margin: 0; padding: 0; }
	html, body { background: transparent; width: 128px; height: 128px; overflow: hidden; }
	</style></head><body><img src="${logo}" style="position:absolute;left:16px;top:16px;width:96px;height:96px;display:block"></body></html>`;
}

test('assets da Chrome Web Store', async () => {
	const browser = await chromium.launch();
	try {
		const logo = await svgDataUri(LOGO_SVG);
		const logoMark = await svgDataUri(LOGO_MARK_SVG);

		const localeImageDirs: Record<Locale, string> = {
			en: EN_IMAGES_DIR,
			pt_BR: PT_IMAGES_DIR,
		};

		for (const locale of ['en', 'pt_BR'] as const) {
			const dir = path.join(STORE_DIR, 'screenshots', locale);
			await mkdir(dir, { recursive: true });
			for (const [i, shot] of SHOTS.entries()) {
				const ui = await pngDataUri(path.join(localeImageDirs[locale], `${shot.image}.png`));
				const file = path.join(dir, `${String(i + 1).padStart(2, '0')}-${shot.image}.jpg`);
				await render(
					browser,
					screenshotHtml(shot, locale, ui, logoMark),
					{ width: 1280, height: 800 },
					file,
					'jpeg',
				);
			}
		}

		const englishCommandCenter = await pngDataUri(path.join(EN_IMAGES_DIR, 'command-center.png'));
		await render(
			browser,
			smallTileHtml(logo),
			{ width: 440, height: 280 },
			path.join(STORE_DIR, 'promo-small-440x280.jpg'),
			'jpeg',
		);
		await render(
			browser,
			marqueeHtml(logo, englishCommandCenter),
			{ width: 1400, height: 560 },
			path.join(STORE_DIR, 'promo-marquee-1400x560.jpg'),
			'jpeg',
		);
		await render(
			browser,
			storeIconHtml(logo),
			{ width: 128, height: 128 },
			path.join(STORE_DIR, 'icon-128.png'),
			'png',
		);
	} finally {
		await browser.close();
	}
});
