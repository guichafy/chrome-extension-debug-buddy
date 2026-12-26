import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { LucideIcon, type LucideIconName } from '@/components/ui/lucide-icon';
import { Separator } from '@/components/ui/separator';
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from '@/components/ui/sheet';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { RecordingToggle } from '@/components/recording/RecordingToggle';
import { LiveInsightsPanel } from '@/components/replay/LiveInsightsPanel';

interface SiteHeaderProps {
	targetTab: {
		id: number | null;
		title: string;
		url: string;
		closed?: boolean;
	};
	isDebugging: boolean;
	onSelectTabClick: () => void;
	onStartDebugging: () => void;
	onStopDebugging: () => void;
}

type TabButtonState = 'empty' | 'available' | 'closed';

function resolveTabButtonState(targetTab: SiteHeaderProps['targetTab']): TabButtonState {
	if (targetTab.closed) return 'closed';
	if (targetTab.id) return 'available';
	return 'empty';
}

export function SiteHeader({
	targetTab,
	isDebugging,
	onSelectTabClick,
	onStartDebugging,
	onStopDebugging,
}: SiteHeaderProps) {
	const { t } = useTranslation('layout');
	const tabState = resolveTabButtonState(targetTab);
	// O background recusa trocar de aba com a análise ativa.
	const tabLocked = isDebugging && tabState === 'available';
	const [liveInsightsCount, setLiveInsightsCount] = useState(0);

	const tabButtonIcon: LucideIconName = tabState === 'closed' ? 'alert-triangle' : 'tab';
	const tabButtonLabel =
		tabState === 'available'
			? targetTab.title
			: tabState === 'closed'
				? t('header.tabUnavailableSelectAnother')
				: t('header.selectTab');
	const analysisLabel = t(isDebugging ? 'header.stopAnalysis' : 'header.startAnalysis');

	return (
		<header className="flex h-12 shrink-0 items-center gap-1.5 border-b bg-card px-2 sm:gap-3">
			<SidebarTrigger className="shrink-0 text-muted-foreground" />
			<Separator orientation="vertical" className="data-[orientation=vertical]:h-5" />
			<TooltipProvider>
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="outline"
							data-tab-state={tabState}
							aria-label={
								tabState === 'closed' && targetTab.title
									? t('header.tabUnavailableAriaLabel', {
											title: targetTab.title,
										})
									: undefined
							}
							className="h-7 min-w-0 max-w-80 justify-start gap-1.5 px-2 text-xs data-[tab-state=closed]:border-destructive/60 data-[tab-state=closed]:text-destructive aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
							aria-disabled={tabLocked || undefined}
							onClick={tabLocked ? undefined : onSelectTabClick}
						>
							<LucideIcon name={tabButtonIcon} className="h-4 w-4 flex-shrink-0" />
							<span className="truncate">{tabButtonLabel}</span>
							<LucideIcon name="chevron-down" className="text-muted-foreground" />
						</Button>
					</TooltipTrigger>
					{tabState === 'available' && (
						<TooltipContent side="bottom" className="max-w-[300px] break-words">
							<div>
								<div className="font-medium">{targetTab.title}</div>
								<div className="text-xs text-muted-foreground">{targetTab.url}</div>
								{tabLocked && <div className="mt-1 text-xs">{t('header.stopToSwitchTab')}</div>}
							</div>
						</TooltipContent>
					)}
					{tabState === 'closed' && (
						<TooltipContent side="bottom" className="max-w-[300px] break-words">
							<div>
								<div className="font-medium text-destructive">
									{t('header.tabNoLongerAvailable')}
								</div>
								{targetTab.title && (
									<div className="text-xs text-muted-foreground">
										{t('header.lastTab', { title: targetTab.title })}
									</div>
								)}
								<div className="mt-1 text-xs">{t('header.clickToSelectNewTab')}</div>
							</div>
						</TooltipContent>
					)}
				</Tooltip>
			</TooltipProvider>

			<Button
				variant="outline"
				size="sm"
				className="h-7 shrink-0 gap-1.5 bg-secondary px-2 text-xs"
				aria-label={analysisLabel}
				title={analysisLabel}
				onClick={isDebugging ? onStopDebugging : onStartDebugging}
				disabled={!isDebugging && tabState !== 'available'}
			>
				<LucideIcon
					name={isDebugging ? 'stop' : 'play'}
					className={isDebugging ? 'text-destructive' : 'text-primary'}
				/>
				<span className="hidden min-[560px]:inline">{analysisLabel}</span>
			</Button>
			<div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-3">
				<RecordingToggle tabId={targetTab.id} interceptionActive={isDebugging} />
				{targetTab.id !== null && (
					<Sheet>
						<SheetTrigger asChild>
							<Button
								variant="ghost"
								size="icon"
								aria-label={t('header.liveInsights')}
								title={t('header.liveInsights')}
								className="relative size-7 text-muted-foreground"
							>
								<LucideIcon name="activity" className="size-4" />
								{liveInsightsCount > 0 && (
									<span className="-top-0.5 -right-0.5 absolute flex h-4 min-w-4 items-center justify-center rounded-full bg-info px-1 font-medium text-[10px] text-info-foreground">
										{liveInsightsCount}
									</span>
								)}
							</Button>
						</SheetTrigger>
						<SheetContent
							side="right"
							className="w-full p-0 sm:w-[640px] sm:max-w-none lg:w-[760px]"
						>
							<SheetHeader className="sr-only">
								<SheetTitle>{t('header.liveInsights')}</SheetTitle>
								<SheetDescription>{t('header.liveInsightsDescription')}</SheetDescription>
							</SheetHeader>
							<LiveInsightsPanel
								tabId={targetTab.id}
								isInterceptionActive={isDebugging}
								onCountChange={setLiveInsightsCount}
							/>
						</SheetContent>
					</Sheet>
				)}
			</div>
		</header>
	);
}
