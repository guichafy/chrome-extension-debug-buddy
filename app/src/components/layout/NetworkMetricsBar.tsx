import { useTranslation } from 'react-i18next';
import { LucideIcon, type LucideIconName } from '@/components/ui/lucide-icon';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import type { MetricsAggregate } from '@/lib/networkMetrics';
import { formatBytes } from './networkMetricsFormat';

interface NetworkMetricsBarProps {
	session: MetricsAggregate;
}

// Métricas da sessão atual, independentes dos filtros e da paginação do histórico.
export function NetworkMetricsBar({ session }: NetworkMetricsBarProps) {
	const { t } = useTranslation('layout');
	if (session.totalRequests === 0) {
		return (
			<div className="flex shrink-0 items-center gap-2 border-l pl-3">
				<span className="text-xs text-muted-foreground">{t('metrics.noRequestsYet')}</span>
			</div>
		);
	}

	return (
		<div className="contents">
			<Pill
				name="requests"
				icon="activity"
				compactValue={String(session.totalRequests)}
				value={t('metrics.requests', { count: session.totalRequests })}
				tooltip={t('metrics.requestsTooltip')}
			/>
			<Separator />
			<Pill
				name="transferred"
				icon="download"
				compactValue={formatBytes(session.totalBytes)}
				value={t('metrics.transferred', { value: formatBytes(session.totalBytes) })}
				tooltip={t('metrics.transferredTooltip')}
			/>
			<Separator />
			<Pill
				name="resources"
				icon="database"
				compactValue={formatBytes(session.totalResourceBytes)}
				value={t('metrics.resources', { value: formatBytes(session.totalResourceBytes) })}
				tooltip={t('metrics.resourcesTooltip')}
			/>
			{session.avgTtfbMs !== null && (
				<>
					<Separator />
					<span>{t('metrics.ttfb', { value: session.avgTtfbMs })}</span>
				</>
			)}
			{session.failedCount > 0 && (
				<span className="text-destructive">
					{t('metrics.failed', { total: session.failedCount })}
				</span>
			)}
		</div>
	);
}

interface PillProps {
	name: string;
	icon: LucideIconName;
	value: string;
	compactValue: string;
	tooltip: string;
}

function Pill({ name, icon, value, compactValue, tooltip }: PillProps) {
	return (
		<TooltipProvider>
			<Tooltip>
				<TooltipTrigger asChild>
					<span
						data-pill={name}
						className="inline-flex items-center gap-1.5 text-muted-foreground text-xs tabular-nums"
					>
						<LucideIcon name={icon} className="h-3.5 w-3.5" aria-hidden="true" />
						<span className="max-lg:sr-only">{value}</span>
						<span aria-hidden="true" className="lg:hidden">
							{compactValue}
						</span>
					</span>
				</TooltipTrigger>
				<TooltipContent side="top" className="max-w-xs text-xs">
					{tooltip}
				</TooltipContent>
			</Tooltip>
		</TooltipProvider>
	);
}

function Separator() {
	return <span aria-hidden="true" className="hidden h-3 border-l lg:block" />;
}
