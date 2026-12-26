import { toRedactionApplied } from '@/lib/session/privacy/config';
import { DEFAULT_REDACTION_CONFIG } from '@/lib/session/privacy/defaults';
import type { RedactionConfig } from '@/lib/session/types';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ExportConfirmDialog } from '../ExportConfirmDialog';

const masked = toRedactionApplied(DEFAULT_REDACTION_CONFIG);
const unmasked = { ...masked, enabled: false };

function renderDialog(captureRedaction: RedactionConfig[] | undefined) {
	const onOpenChange = vi.fn();
	const onConfirm = vi.fn();
	render(
		<ExportConfirmDialog
			open={true}
			onOpenChange={onOpenChange}
			onConfirm={onConfirm}
			captureRedaction={captureRedaction}
		/>,
	);
	return { onOpenChange, onConfirm };
}

describe('ExportConfirmDialog', () => {
	it('avisa sobre o conteúdo sensível', () => {
		renderDialog([masked]);
		expect(screen.getByText(/Authorization headers e cookies/i)).toBeInTheDocument();
		expect(screen.getByText(/senha, token ou número de cartão/i)).toBeInTheDocument();
	});

	it('resume a redação que valeu durante a gravação, com a contagem real', () => {
		renderDialog([masked]);
		expect(screen.getByText(/Mascaramento aplicado durante a gravação/i)).toBeInTheDocument();
		expect(screen.getByText(/Headers redigidos:/i)).toHaveTextContent('6 chaves + 2 regex');
		expect(screen.getByText(/Body — regex aplicadas:/i)).toHaveTextContent('4');
		// A config atual é irrelevante para um arquivo já gravado.
		expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
	});

	it('alerta quando a gravação foi feita sem mascaramento', () => {
		renderDialog([unmasked]);
		expect(screen.getByText(/sem redação/i)).toBeInTheDocument();
		expect(screen.queryByText(/Headers redigidos:/i)).toBeNull();
	});

	it('mostra cada configuração quando ela mudou no meio da gravação', () => {
		renderDialog([unmasked, masked]);
		expect(screen.getByText('No início da gravação')).toBeInTheDocument();
		expect(screen.getByText('Depois da mudança 1')).toBeInTheDocument();
		expect(screen.getByText(/sem redação/i)).toBeInTheDocument();
		expect(screen.getByText(/Headers redigidos:/i)).toBeInTheDocument();
	});

	it('não afirma nada sobre sessões que não registraram a redação', () => {
		renderDialog(undefined);
		expect(screen.getByText(/Trate o conteúdo como não mascarado/i)).toBeInTheDocument();
	});

	it('botão "Entendi, exportar" chama onConfirm e fecha', async () => {
		const { onConfirm, onOpenChange } = renderDialog([masked]);
		await userEvent.setup().click(screen.getByRole('button', { name: /Entendi/i }));
		expect(onConfirm).toHaveBeenCalledOnce();
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it('botão Cancelar fecha sem chamar onConfirm', async () => {
		const { onConfirm, onOpenChange } = renderDialog([masked]);
		await userEvent.setup().click(screen.getByRole('button', { name: /Cancelar/i }));
		expect(onConfirm).not.toHaveBeenCalled();
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});
});
