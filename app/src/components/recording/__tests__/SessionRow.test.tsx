import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import JSZip from 'jszip';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { sessionStore } from '@/lib/session/storage';
import type { Session } from '@/lib/session/types';
import { SessionRow } from '../SessionRow';

vi.mock('@/lib/session/storage', () => ({ sessionStore: { get: vi.fn() } }));
vi.mock('../ExportConfirmDialog', () => ({
	ExportConfirmDialog: ({ open, onConfirm }: { open: boolean; onConfirm: () => void }) =>
		open ? (
			<button type="button" onClick={onConfirm}>
				confirmar
			</button>
		) : null,
}));

const session: Session = {
	id: 'sess_1',
	schemaVersion: 1,
	startedAt: 1_000,
	endedAt: 2_000,
	origin: 'recorded',
	tabId: 1,
	metadata: {
		initialUrl: 'https://example.test/',
		userAgent: 'jsdom',
		viewportSize: { w: 1280, h: 720 },
		canvasCaptureEnabled: false,
	},
	detectionPhases: [],
	events: [],
};

async function exportSession() {
	const user = userEvent.setup();
	render(
		<MemoryRouter>
			<SessionRow session={session} onDelete={vi.fn()} />
		</MemoryRouter>,
	);
	await user.click(screen.getByRole('button', { name: 'Exportar' }));
	await user.click(screen.getByRole('button', { name: 'confirmar' }));
}

describe('SessionRow — exportar', () => {
	const createObjectURL = vi.fn((_blob: Blob) => 'blob:x');

	beforeEach(() => {
		vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
		vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.clearAllMocks();
	});

	test('gera o arquivo na página, sem trafegar a sessão por mensagem', async () => {
		vi.mocked(sessionStore.get).mockResolvedValue({ ...session, endedAt: 9_000 });
		await exportSession();

		await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
		const zip = await JSZip.loadAsync(await createObjectURL.mock.calls[0][0].arrayBuffer());
		const exported = JSON.parse(await zip.file('session.json')!.async('text'));
		// Versão persistida mais recente, não a da lista.
		expect(exported.endedAt).toBe(9_000);
		expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
		expect(screen.queryByRole('alert')).toBeNull();
	});

	test('mostra o motivo quando a exportação falha', async () => {
		vi.mocked(sessionStore.get).mockRejectedValue(new Error('disco cheio'));
		await exportSession();
		expect(await screen.findByRole('alert')).toHaveTextContent('Falha ao exportar: disco cheio');
		expect(screen.getByRole('button', { name: 'Exportar' })).toBeEnabled();
	});

	test('mostra o motivo quando a sessão não existe mais', async () => {
		vi.mocked(sessionStore.get).mockResolvedValue(null);
		await exportSession();
		expect(await screen.findByRole('alert')).toHaveTextContent('sessão não encontrada');
	});
});
