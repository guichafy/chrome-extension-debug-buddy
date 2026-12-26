import { expect, test } from '@playwright/test';
import { getExtensionId, launchExtensionContext } from '../helpers/extension';

test('preserva URL, seleção e filtros ao mover o inspetor e estreitar o painel', async () => {
	const context = await launchExtensionContext({ viewport: { width: 1366, height: 768 } });
	try {
		const extId = await getExtensionId(context);
		const target = await context.newPage();
		await target.goto('http://localhost:3100/target.html');
		const page = await context.newPage();
		await page.goto(`chrome-extension://${extId}/sidepanel.html`);
		await page.getByRole('button', { name: 'Selecionar Aba' }).click();
		await page.getByRole('option', { name: /target\.html/ }).click();
		await page.getByRole('button', { name: 'Iniciar Análise' }).click();
		await expect(page.getByRole('button', { name: 'Parar Análise' })).toBeVisible();
		await target.evaluate(async () => {
			await fetch('/api/users');
			await fetch('/api/missing');
		});
		const users = page.getByRole('button', { name: /\/api\/users/ });
		const missing = page.getByRole('button', { name: /\/api\/missing/ });
		await expect(users).toBeVisible();
		await missing.click();
		const inspector = page.getByTestId('request-inspector-header');
		await expect(inspector).toContainText('/api/missing');
		await expect(inspector).toContainText('404');
		const tableFits = () =>
			page.locator('.data-table-container').evaluate((el) => el.scrollWidth <= el.clientWidth);
		await expect.poll(tableFits).toBe(true);
		await expect(page.getByRole('columnheader', { name: 'URL' })).toBeInViewport();
		await page.getByRole('button', { name: 'Posicionar inspetor abaixo' }).click();
		const right = page.getByRole('button', { name: 'Posicionar inspetor à direita' });
		await expect(right).toBeVisible();
		await right.click();
		await expect(inspector).toContainText('/api/missing');
		await page.getByRole('button', { name: '4xx', exact: true }).click();
		await expect(users).toHaveCount(0);
		await expect(inspector).toContainText('/api/missing');
		await page.setViewportSize({ width: 360, height: 740 });
		await expect.poll(tableFits).toBe(true);
		await expect(missing).toBeInViewport();
		await expect(inspector).toBeInViewport();
		await expect(page.getByRole('button', { name: 'Posicionar inspetor abaixo' })).toBeHidden();
		await expect(missing.getByText('/api/missing', { exact: true })).toBeInViewport();
		await page.getByRole('button', { name: '4xx', exact: true }).click();
		await expect(users).toBeInViewport();
		await missing.focus();
		await missing.press('ArrowDown');
		await expect(inspector).toContainText('/api/users');
		await page.getByRole('tab', { name: 'Response' }).click();
		await expect(page.getByText(/real-user/)).toBeVisible();
		const close = page.getByRole('button', { name: 'Fechar inspector' });
		await expect(close).toBeInViewport();
		await close.click();
		await expect(inspector).toHaveCount(0);
		await page.getByRole('button', { name: 'Parar Análise' }).click();
	} finally {
		await context.close();
	}
});
