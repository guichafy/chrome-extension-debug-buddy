import { cn } from '@/lib/utils';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import { INVALID_HOSTNAME } from './types';

interface DomainChipFilterProps {
	domains: { name: string; count: number }[];
	total: number;
	active: string | null;
	onChange: (domain: string | null) => void;
}

const Chip: React.FC<{
	label: string;
	count: number;
	pressed: boolean;
	onClick: () => void;
	ariaLabel?: string;
}> = ({ label, count, pressed, onClick, ariaLabel }) => (
	<button
		type="button"
		aria-pressed={pressed}
		aria-label={ariaLabel}
		onClick={onClick}
		className={cn(
			'inline-flex max-w-full items-center gap-1.5 rounded-sm border px-2 py-0.5 text-xs transition-colors',
			pressed
				? 'border-primary/50 bg-accent text-primary'
				: 'border-input bg-background text-foreground hover:bg-accent',
		)}
	>
		<span className="truncate">{label}</span>
		<span
			className={cn('text-[10px] tabular-nums', pressed ? 'opacity-80' : 'text-muted-foreground')}
		>
			{count}
		</span>
	</button>
);

export const DomainChipFilter: React.FC<DomainChipFilterProps> = ({
	domains,
	total,
	active,
	onChange,
}) => {
	const { t } = useTranslation('selectTab');
	return (
		<div className="flex flex-wrap gap-1.5">
			<Chip
				label={t('domains.all')}
				count={total}
				pressed={active === null}
				onClick={() => onChange(null)}
				ariaLabel={t('domains.allAriaLabel')}
			/>
			{domains.map((d) => (
				<Chip
					key={d.name}
					label={d.name === INVALID_HOSTNAME ? t('list.invalidUrl') : d.name}
					count={d.count}
					pressed={active === d.name}
					onClick={() => onChange(d.name)}
				/>
			))}
		</div>
	);
};
