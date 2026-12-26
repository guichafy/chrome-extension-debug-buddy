import { useTranslation } from 'react-i18next';
import { useRouteError } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { LucideIcon } from '@/components/ui/lucide-icon';

/** Mostra o erro de renderização de uma rota no lugar de uma tela em branco. */
export function RouteError() {
	const { t } = useTranslation('common');
	const error = useRouteError();
	const message = error instanceof Error ? error.message : String(error);

	return (
		<div className="space-y-3 p-6" role="alert" data-testid="route-error">
			<div className="flex items-center gap-2 text-sm font-medium text-destructive">
				<LucideIcon name="alert-triangle" className="h-4 w-4" />
				{t('errors.pageCrashed')}
			</div>
			<pre className="overflow-auto whitespace-pre-wrap rounded border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
				{message}
			</pre>
			<p className="text-sm text-muted-foreground">{t('errors.pageCrashedHint')}</p>
			<Button variant="outline" size="sm" onClick={() => window.location.reload()}>
				{t('actions.reload')}
			</Button>
		</div>
	);
}
