// Gera as screenshots do README (`docs/images/`, em pt-BR) e as capturas em
// inglês (`app/.playwright/docs-en/`, usadas por `store-assets.spec.ts`) a
// partir da extensão real em `dist/`, interceptando a loja fictícia de
// `fixtures/index.html`. Rodar com `npm run docs:screenshots`.

import { expect, type Page, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LanguageCode } from '../../src/i18n/languages';
import type { Rule } from '../../src/types/rules';
import { getExtensionId, launchExtensionContext } from '../helpers/extension';
import { seedRules } from '../helpers/seed';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PT_IMAGES_DIR = path.resolve(__dirname, '../../../docs/images');
const EN_IMAGES_DIR = path.resolve(__dirname, '../../.playwright/docs-en');
const STORE_URL = 'http://localhost:3200/index.html';

const created = new Date(2026, 9, 1, 12).getTime();

function rule(overrides: Partial<Rule> & Pick<Rule, 'id' | 'name' | 'stage'>): Rule {
	return {
		enabled: true,
		matchers: [],
		actions: [],
		createdAt: created,
		updatedAt: created,
		...overrides,
	};
}

const url = (pattern: string) => ({ type: 'url' as const, enabled: true, pattern, isRegex: false });

interface LocaleConfig {
	uiLanguage: LanguageCode;
	outDir: string;
	labels: {
		selectTab: RegExp;
		startAnalysis: RegExp;
		stopAnalysis: RegExp;
		recordingSwitch: string;
		closeInspector: string;
		editRule: string;
		next: RegExp;
		headersTab: string;
		cancel: string;
	};
	rules: Rule[];
}

function buildRules(names: {
	auth: string;
	cart: string;
	orders: string;
	checkout: string;
	products: string;
	inventory: string;
	inventoryDescription: string;
	offline: string;
}): Rule[] {
	return [
		rule({
			id: 'docs-auth',
			name: names.auth,
			stage: 'request',
			matchers: [url('/api/profile')],
			actions: [
				{
					type: 'requestModify',
					enabled: true,
					addHeaders: { Authorization: 'Bearer demo-token', 'X-Debug-Buddy': 'readme' },
				},
			],
		}),
		rule({
			id: 'docs-cart',
			name: names.cart,
			stage: 'request',
			matchers: [url('/api/cart')],
			actions: [
				{
					type: 'mock',
					enabled: true,
					status: 200,
					headers: { 'Content-Type': 'application/json' },
					body: '{"items":[],"total":0}',
				},
			],
		}),
		rule({
			id: 'docs-orders',
			name: names.orders,
			stage: 'request',
			matchers: [url('/api/orders')],
			actions: [{ type: 'requestDelay', enabled: true, timeMs: 1200 }],
		}),
		rule({
			id: 'docs-checkout',
			name: names.checkout,
			stage: 'request',
			matchers: [url('/api/checkout'), { type: 'method', enabled: true, method: 'POST' }],
			actions: [{ type: 'block', enabled: true, errorReason: 'ConnectionRefused' }],
		}),
		rule({
			id: 'docs-products',
			name: names.products,
			stage: 'response',
			matchers: [url('/api/products')],
			actions: [
				{
					type: 'transform',
					enabled: true,
					mode: 'declarative',
					operations: [{ id: 'op-1', type: 'replace', path: '$.products[0].price', value: '0' }],
				},
			],
		}),
		rule({
			id: 'docs-inventory',
			name: names.inventory,
			stage: 'request',
			matchers: [url('/api/inventory')],
			actions: [{ type: 'breakpoint', enabled: true, description: names.inventoryDescription }],
		}),
		rule({
			id: 'docs-offline',
			name: names.offline,
			stage: 'response',
			enabled: false,
			matchers: [url('/api/')],
			actions: [
				{
					type: 'mock',
					enabled: true,
					status: 503,
					headers: { 'Content-Type': 'application/json' },
					body: '{"error":"maintenance"}',
				},
			],
		}),
	];
}

const LOCALE_CONFIGS: Record<'pt-BR' | 'en', LocaleConfig> = {
	'pt-BR': {
		uiLanguage: 'pt-BR',
		outDir: PT_IMAGES_DIR,
		labels: {
			selectTab: /selecionar aba/i,
			startAnalysis: /iniciar análise/i,
			stopAnalysis: /parar análise/i,
			recordingSwitch: 'Gravação',
			closeInspector: 'Fechar inspector',
			editRule: 'Editar regra',
			next: /próximo/i,
			headersTab: 'Headers',
			cancel: 'Cancelar',
		},
		rules: buildRules({
			auth: 'Injeta token de auth no perfil',
			cart: 'Mock de carrinho vazio',
			orders: 'Latência de 1,2s em pedidos',
			checkout: 'Derruba o checkout',
			products: 'Zera o preço do primeiro produto',
			inventory: 'Pausa consulta de estoque',
			inventoryDescription: 'Inspecionar antes do envio',
			offline: 'Simula API fora do ar',
		}),
	},
	en: {
		uiLanguage: 'en',
		outDir: EN_IMAGES_DIR,
		labels: {
			selectTab: /select tab/i,
			startAnalysis: /start analysis/i,
			stopAnalysis: /stop analysis/i,
			recordingSwitch: 'Recording',
			closeInspector: 'Close inspector',
			editRule: 'Edit rule',
			next: /next/i,
			headersTab: 'Headers',
			cancel: 'Cancel',
		},
		rules: buildRules({
			auth: 'Inject auth token on profile',
			cart: 'Mock empty cart response',
			orders: 'Add 1.2s latency to orders',
			checkout: 'Block checkout endpoint',
			products: 'Zero out first product price',
			inventory: 'Pause inventory check',
			inventoryDescription: 'Inspect payload before dispatch',
			offline: 'Simulate API outage',
		}),
	},
};

async function shot(page: Page, outDir: string, name: string): Promise<void> {
	// Deixa animações/toasts assentarem antes de capturar.
	await page.waitForTimeout(600);
	await page.screenshot({ path: path.join(outDir, `${name}.png`) });
}

async function captureLocale(config: LocaleConfig): Promise<void> {
	await mkdir(config.outDir, { recursive: true });
	const context = await launchExtensionContext({
		viewport: { width: 1440, height: 900 },
		deviceScaleFactor: 2,
		uiLanguage: config.uiLanguage,
	});
	try {
		const extId = await getExtensionId(context);
		const ext = (hash: string) => `chrome-extension://${extId}/options.html#${hash}`;
		await seedRules(context, config.rules);

		const store = await context.newPage();
		await store.goto(STORE_URL);

		const ui = await context.newPage();
		await ui.goto(ext('/command-center'));
		await ui.getByRole('button', { name: config.labels.selectTab }).click();
		await ui.getByRole('option', { name: /acme store/i }).click();
		await ui.getByRole('button', { name: config.labels.startAnalysis }).click();
		await expect(ui.getByRole('button', { name: config.labels.stopAnalysis })).toBeVisible();

		// A gravação de sessão (Session Replay) liga sozinha junto com a
		// interceptação — só é desligada no fim, antes de abrir o replay.
		await expect(ui.getByRole('switch', { name: config.labels.recordingSwitch })).toBeChecked();

		await store.bringToFront();
		await store.reload();
		await store.evaluate(() =>
			(window as unknown as { loadStore: () => Promise<void> }).loadStore(),
		);
		await store.mouse.move(300, 160);
		await store.mouse.click(300, 160);
		await store.mouse.wheel(0, 200);

		// 1. Command Center com tráfego misto.
		await ui.bringToFront();
		await ui.goto(ext('/command-center'));
		await expect
			.poll(async () => ui.locator('tr', { hasText: '/api/' }).count(), { timeout: 15_000 })
			.toBeGreaterThanOrEqual(7);
		await shot(ui, config.outDir, 'command-center');

		// 2. Inspector de uma request mockada (Overview).
		await ui.locator('tr', { hasText: '/api/cart' }).first().click();
		await shot(ui, config.outDir, 'request-inspector');
		await ui.getByRole('button', { name: config.labels.closeInspector }).click();

		// 3. Breakpoint pendente: dock com ações e atalhos.
		const pending = store.evaluate(() =>
			(window as unknown as { checkInventory: () => Promise<unknown> }).checkInventory(),
		);
		const approve = ui.getByTestId('pending-action-dock-approve-next');
		await expect(approve).toBeVisible({ timeout: 10_000 });
		await shot(ui, config.outDir, 'pending-breakpoint');
		await approve.click();
		await pending;

		// 4. Rules Lab.
		await ui.goto(ext('/rules-lab'));
		await expect(ui.getByTestId('rule-row-docs-auth')).toBeVisible();
		await shot(ui, config.outDir, 'rules-lab');

		// 5. Editor de regra no passo "Ação".
		await ui
			.getByTestId('rule-row-docs-auth')
			.getByRole('button', { name: config.labels.editRule })
			.click();
		await ui.getByRole('button', { name: config.labels.next }).click();
		await ui.getByRole('button', { name: config.labels.next }).click();
		await ui.getByRole('tab', { name: config.labels.headersTab }).click();
		await shot(ui, config.outDir, 'rule-editor');
		await ui.getByRole('button', { name: config.labels.cancel }).click();

		// 6. Sessões + Replay: encerra a gravação e abre a sessão gravada.
		await ui.getByRole('switch', { name: config.labels.recordingSwitch }).click();
		await expect(ui.getByRole('switch', { name: config.labels.recordingSwitch })).not.toBeChecked();
		await ui.goto(ext('/sessions'));
		const sessionLink = ui.getByRole('link', { name: /localhost:3200/ }).first();
		await expect(sessionLink).toBeVisible();

		await sessionLink.click();
		await ui.waitForTimeout(2000);
		// Leva o player pro fim da gravação (estado final da página).
		const progress = ui.locator('.rr-progress');
		await expect(progress).toBeVisible();
		const position = await progress.evaluate((el) => ({
			x: el.clientWidth * 0.95,
			y: el.clientHeight / 2,
		}));
		await progress.click({ position });
		await ui.waitForTimeout(1000);
		await shot(ui, config.outDir, 'session-replay');
	} finally {
		await context.close();
	}
}

test('screenshots do README (pt-BR)', async () => {
	await captureLocale(LOCALE_CONFIGS['pt-BR']);
});

test('screenshots da loja (en)', async () => {
	await captureLocale(LOCALE_CONFIGS.en);
});
