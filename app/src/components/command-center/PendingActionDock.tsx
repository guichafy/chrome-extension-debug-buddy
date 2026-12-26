import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { LucideIcon } from '@/components/ui/lucide-icon';
import { cn } from '@/lib/utils';

interface PendingActionDockProps {
	pendingCount: number;
	currentIndex: number | null;
	hasSelectedPending: boolean;
	nextPendingUrl: string | null;
	onApproveNext: () => void;
	onEditNext: () => void;
	onCreateMockNext: () => void;
	onIgnoreAll: () => void;
	onViewPending: () => void;
}

export function PendingActionDock({
	pendingCount,
	currentIndex,
	hasSelectedPending,
	nextPendingUrl,
	onApproveNext,
	onEditNext,
	onCreateMockNext,
	onIgnoreAll,
	onViewPending,
}: PendingActionDockProps) {
	const { t } = useTranslation('commandCenter');
	if (pendingCount === 0) return null;

	// O dock sempre opera sobre uma única request — a selecionada (se houver)
	// ou a primeira da fila (resolução no Layout). As ações usam labels
	// fixos e o indicador "i / N" só aparece quando há pausada selecionada,
	// para deixar claro qual posição o usuário está olhando dentro da fila.
	const positionLabel =
		hasSelectedPending && currentIndex !== null ? `${currentIndex + 1} / ${pendingCount}` : null;

	const counterLabel = t('dock.paused', { count: pendingCount });
	const navDisabled = pendingCount < 2;

	return (
		<section
			className="flex shrink-0 flex-col gap-1 border-t border-warning/50 bg-card px-2 py-1.5 text-xs lg:flex-row lg:items-center lg:gap-3"
			aria-label={t('dock.ariaLabel')}
			data-testid="pending-action-dock"
		>
			<div className="flex min-w-0 flex-1 items-center gap-2">
				<div className="flex items-center gap-2">
					<LucideIcon name="hourglass" className="h-4 w-4 shrink-0 text-warning" />
					<span
						className="whitespace-nowrap font-semibold text-warning"
						data-testid="pending-action-dock-counter"
					>
						{counterLabel}
					</span>
				</div>
				{positionLabel && (
					<span
						className="shrink-0 font-mono text-xs text-muted-foreground"
						data-testid="pending-action-dock-position"
						aria-live="polite"
						aria-atomic="true"
					>
						{positionLabel}
					</span>
				)}
				<div
					className="min-w-0 truncate font-mono text-xs text-muted-foreground"
					title={nextPendingUrl ?? undefined}
					data-testid="pending-action-dock-next-url"
				>
					{nextPendingUrl ?? '—'}
				</div>
			</div>
			<div className="flex flex-wrap items-center gap-1 [&>button]:h-7 [&>button]:gap-1 [&>button]:px-2 [&>button]:text-xs">
				<Button
					type="button"
					size="sm"
					onClick={onApproveNext}
					variant="secondary"
					className="border border-warning/50 text-warning"
					data-testid="pending-action-dock-approve-next"
				>
					<LucideIcon name="arrow-right" className="size-3.5" />
					{t('dock.approve')}
				</Button>
				<Button
					type="button"
					size="sm"
					variant="outline"
					onClick={onEditNext}
					data-testid="pending-action-dock-edit-next"
				>
					<LucideIcon name="file-edit" className="size-3.5" />
					{t('dock.edit')}
				</Button>
				<Button
					type="button"
					size="sm"
					variant="outline"
					onClick={onCreateMockNext}
					data-testid="pending-action-dock-create-mock-next"
				>
					<LucideIcon name="copy" className="size-3.5" />
					{t('dock.createMock')}
				</Button>

				<Button
					type="button"
					size="sm"
					variant="outline"
					onClick={onViewPending}
					data-testid="pending-action-dock-view-pending"
				>
					{t('dock.viewPending')}
				</Button>
				<Button
					type="button"
					size="sm"
					variant="outline"
					onClick={onIgnoreAll}
					data-testid="pending-action-dock-ignore-all"
				>
					{t('dock.ignoreAll')}
				</Button>
			</div>
			<div className="hidden gap-3 border-l pl-3 text-xs min-[1400px]:flex">
				<HotkeyRow keyName="A" label={t('dock.hotkeys.approve')} disabled={false} />
				<HotkeyRow keyName="I" label={t('dock.hotkeys.ignore')} disabled={false} />
				<HotkeyRow keyName="J" label={t('dock.hotkeys.next')} disabled={navDisabled} />
				<HotkeyRow keyName="K" label={t('dock.hotkeys.previous')} disabled={navDisabled} />
			</div>
		</section>
	);
}

function HotkeyRow({
	keyName,
	label,
	disabled,
}: {
	keyName: string;
	label: string;
	disabled: boolean;
}) {
	return (
		<div
			className={cn('flex items-center gap-1.5 text-muted-foreground', disabled && 'opacity-40')}
		>
			<span className="text-foreground/90">{label}</span>
			<Kbd>{keyName}</Kbd>
		</div>
	);
}
