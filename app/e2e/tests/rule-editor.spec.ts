import { expect, test } from '@playwright/test';
import { getExtensionId, launchExtensionContext } from '../helpers/extension';

test('reabrir a confirmação de descarte mantém os botões e a página clicáveis', async () => {
	const context = await launchExtensionContext();
	try {
		const extId = await getExtensionId(context);
		const page = await context.newPage();
		await page.goto(`chrome-extension://${extId}/options.html#/rules-lab`);

		const create = page.getByRole('button', { name: 'Nova regra' });
		await create.click();
		await page.getByTestId('preset-blank').click();
		await page.getByTestId('rule-wizard-stage-trigger').click();
		await page.getByTestId('rule-wizard-stage-option-response').click();

		const cancel = page.getByRole('button', { name: 'Cancelar' });
		await cancel.click();
		await page.getByRole('button', { name: 'Continuar editando' }).click();
		await cancel.click();
		await page.getByRole('button', { name: 'Descartar', exact: true }).click();
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await expect(page.getByRole('alertdialog')).toHaveCount(0);

		await create.click();
		await expect(page.getByTestId('preset-blank')).toBeVisible();
	} finally {
		await context.close();
	}
});
