import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { LucideIcon } from '@/components/ui/lucide-icon';

interface ActionErrorBannerProps {
	message: string;
	onDismiss: () => void;
}

/** Falha de uma ação global (aba alvo, pendências), visível em qualquer rota. */
export function ActionErrorBanner({ message, onDismiss }: ActionErrorBannerProps) {
	const { t } = useTranslation('layout');
	return (
		<div
			role="alert"
			className="flex items-start gap-2 border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive lg:px-6"
			data-testid="action-error"
		>
			<LucideIcon name="alert-triangle" className="mt-0.5 h-4 w-4 shrink-0" />
			<p className="min-w-0 flex-1 whitespace-pre-line break-words">{message}</p>
			<Button
				variant="ghost"
				size="icon"
				className="h-6 w-6 shrink-0"
				onClick={onDismiss}
				aria-label={t('actionError.dismiss')}
			>
				<LucideIcon name="x" className="h-3.5 w-3.5" />
			</Button>
		</div>
	);
}
