import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { LucideIcon } from '@/components/ui/lucide-icon';

interface RulesEmptyStateProps {
	onCreate: () => void;
	onImport: () => void;
}

export function RulesEmptyState({ onCreate, onImport }: RulesEmptyStateProps) {
	const { t } = useTranslation('rulesLab');
	return (
		<div
			className="flex flex-col items-center justify-center px-6 py-16 text-center"
			data-testid="rules-empty-state"
		>
			<div className="mb-3 text-muted-foreground">
				<LucideIcon name="flask" className="h-6 w-6" />
			</div>
			<h3 className="mb-1 text-sm font-semibold">{t('empty.title')}</h3>
			<p className="mb-4 max-w-md text-xs text-muted-foreground">{t('empty.description')}</p>
			<div className="flex flex-wrap items-center justify-center gap-2">
				<Button
					onClick={onCreate}
					variant="secondary"
					className="h-7 gap-2 px-2 text-xs"
					data-testid="empty-state-create"
				>
					<LucideIcon name="plus" className="h-4 w-4" />
					{t('empty.create')}
				</Button>
				<Button variant="outline" onClick={onImport} className="h-7 gap-2 px-2 text-xs">
					<LucideIcon name="upload" className="h-4 w-4" />
					{t('empty.importJson')}
				</Button>
			</div>
		</div>
	);
}

export default RulesEmptyState;
