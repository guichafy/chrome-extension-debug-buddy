#!/usr/bin/env node
/**
 * Rasteriza os ícones PNG da extensão (`app/images/icon_{16,32,48,64,128}px.png`)
 * a partir da marca vetorial canônica (`app/images/logo.svg`) via Chromium.
 *
 * Rodar de `app/` com `npm run icons:generate`.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IMAGES_DIR = path.resolve(__dirname, '../images');
const SOURCE_SVG = path.join(IMAGES_DIR, 'logo.svg');
const SIZES = [16, 32, 48, 64, 128];

const svg = await readFile(SOURCE_SVG, 'utf8');
if (!svg.includes('<svg')) {
	throw new Error(`Arquivo SVG inválido em ${SOURCE_SVG}`);
}

const dataUri = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;

const browser = await chromium.launch();
try {
	for (const size of SIZES) {
		const page = await browser.newPage({
			viewport: { width: size, height: size },
			deviceScaleFactor: 1,
		});
		await page.setContent(`<!doctype html><html><head><style>
			* { margin: 0; padding: 0; }
			html, body { width: ${size}px; height: ${size}px; background: transparent; overflow: hidden; }
			img { display: block; width: ${size}px; height: ${size}px; }
		</style></head><body><img src="${dataUri}" alt="" /></body></html>`);
		const outPath = path.join(IMAGES_DIR, `icon_${size}px.png`);
		await page.screenshot({ path: outPath, type: 'png', omitBackground: true });
		await page.close();
		console.log(`✓ Gerado ${path.relative(process.cwd(), outPath)} (${size}x${size})`);
	}
} finally {
	await browser.close();
}
