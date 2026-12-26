import { ImportButton } from '@/components/recording/ImportButton';
import { SessionRow } from '@/components/recording/SessionRow';
import { useSessions } from '@/hooks/useSessions';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

export function SessionsPage() {
	const { t } = useTranslation('sessions');
	const { sessions, refresh, deleteSession } = useSessions();
	const [deleteError, setDeleteError] = useState<string | null>(null);

	const handleDelete = async (id: string) => {
		setDeleteError(null);
		try {
			await deleteSession(id);
		} catch (err) {
			setDeleteError(
				t('page.deleteFailed', { error: err instanceof Error ? err.message : String(err) }),
			);
		}
	};

	return (
		<div className="flex flex-col">
			<div className="flex flex-wrap items-center justify-between gap-1 border-b bg-card px-3 py-2 [&_button]:h-7 [&_button]:text-xs">
				<h1 className="font-semibold text-sm">{t('page.title')}</h1>
				<div className="flex items-center gap-3">
					<span className="text-muted-foreground text-xs">
						{t('page.retention', { saved: sessions.length, limit: 10 })}
					</span>
					<ImportButton onImported={() => void refresh()} />
				</div>
			</div>
			{deleteError && (
				<p role="alert" className="break-words text-destructive text-sm">
					{deleteError}
				</p>
			)}
			{sessions.length === 0 ? (
				<p className="px-3 py-12 text-center text-muted-foreground text-xs">{t('page.empty')}</p>
			) : (
				<div className="flex flex-col">
					{sessions.map((s) => (
						<SessionRow key={s.id} session={s} onDelete={(id) => void handleDelete(id)} />
					))}
				</div>
			)}
		</div>
	);
}
