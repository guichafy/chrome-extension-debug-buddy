import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { sessionStore } from '@/lib/session/storage';
import type { Session } from '@/lib/session/types';
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ExportConfirmDialog } from './ExportConfirmDialog';

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(ms: number | null, t: TFunction<'sessions'>): string {
	if (ms === null) return t('row.inProgress');
	const totalSec = Math.floor(ms / 1000);
	const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
	const ss = String(totalSec % 60).padStart(2, '0');
	return `${mm}:${ss}`;
}

interface Props {
	session: Session;
	onDelete: (id: string) => void;
}

export function SessionRow({ session, onDelete }: Props) {
	const { t, i18n } = useTranslation('sessions');
	// Estimativa quick — bytes reais persistidos são ~5% maior por overhead IDB.
	const sizeBytes = JSON.stringify(session).length;
	const duration = session.endedAt !== null ? session.endedAt - session.startedAt : null;

	const [exportOpen, setExportOpen] = useState(false);
	const [exporting, setExporting] = useState(false);
	const [exportError, setExportError] = useState<string | null>(null);

	const onConfirmExport = async () => {
		setExportError(null);
		setExporting(true);
		try {
			// Relê a sessão: a lista é atualizada a cada 5 s e uma gravação em
			// andamento pode ter eventos mais novos.
			const current = await sessionStore.get(session.id);
			if (!current) throw new Error(t('row.notFound'));
			// Sob demanda: o exportador embute o player do rrweb.
			const { serializeSession } = await import('@/lib/session/exporter');
			const blob = new Blob([await serializeSession(current)], { type: 'application/zip' });
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = `${session.id}.dbsession`;
			a.click();
			URL.revokeObjectURL(url);
		} catch (err) {
			setExportError(
				t('row.exportFailed', { error: err instanceof Error ? err.message : String(err) }),
			);
		} finally {
			setExporting(false);
		}
	};

	return (
		<div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5 text-xs hover:bg-muted/50 lg:grid lg:grid-cols-[auto_minmax(0,1fr)_auto_auto_auto_auto_auto]">
			<Badge
				variant="outline"
				className="rounded-sm px-1.5 text-[11px] font-medium text-muted-foreground"
			>
				{session.origin === 'recorded' ? t('row.recorded') : t('row.imported')}
			</Badge>
			<Link
				to={`/replay/${session.id}`}
				title={session.metadata.initialUrl}
				className="order-first w-full truncate font-mono text-xs hover:underline lg:order-none"
			>
				{session.metadata.initialUrl}
			</Link>
			<span className="font-mono text-xs">{formatDuration(duration, t)}</span>
			<span className="font-mono text-xs">{formatBytes(sizeBytes)}</span>
			<span className="text-muted-foreground text-xs">
				{new Date(session.startedAt).toLocaleString(i18n.language)}
			</span>
			<Button
				size="sm"
				variant="ghost"
				className="h-7 px-2 text-xs"
				disabled={exporting}
				onClick={() => setExportOpen(true)}
			>
				{exporting ? t('row.exporting') : t('row.export')}
			</Button>
			<Button
				size="sm"
				variant="ghost"
				className="h-7 px-2 text-xs"
				onClick={() => onDelete(session.id)}
			>
				{t('row.delete')}
			</Button>
			{exportError && (
				<p role="alert" className="col-span-full break-words text-destructive text-xs">
					{exportError}
				</p>
			)}
			<ExportConfirmDialog
				open={exportOpen}
				onOpenChange={setExportOpen}
				onConfirm={() => void onConfirmExport()}
				captureRedaction={session.captureRedaction}
			/>
		</div>
	);
}
