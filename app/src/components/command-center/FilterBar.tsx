import { useTranslation } from 'react-i18next';
import * as React from 'react';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command';
import { LucideIcon } from '@/components/ui/lucide-icon';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { buildSuggestions, type FilterSuggestion } from '@/lib/filterSuggestions';
import type { Filter } from '@/types/filters';
import type { InterceptedResponse } from '@/types/intercepted';
import { SLOW_THRESHOLD_MS } from '@/lib/networkMetrics';
import { FilterChip } from './FilterChip';

const QUICK_FILTERS = [
	{ field: 'status', operator: 'is', value: '4xx' },
	{ field: 'status', operator: 'is', value: '5xx' },
	{ field: 'duration', operator: 'gte', value: String(SLOW_THRESHOLD_MS) },
] as const satisfies ReadonlyArray<Omit<Filter, 'id'>>;

interface FilterBarProps {
	filters: Filter[];
	onFiltersChange: (filters: Filter[]) => void;
	requests: Record<string, InterceptedResponse>;
}

type PopoverInteractOutsideEvent = Parameters<
	NonNullable<React.ComponentPropsWithoutRef<typeof PopoverContent>['onInteractOutside']>
>[0];

export function FilterBar({ filters, onFiltersChange, requests }: FilterBarProps) {
	const { t, i18n } = useTranslation('commandCenter');
	const rootRef = React.useRef<HTMLDivElement>(null);
	const inputRef = React.useRef<HTMLInputElement>(null);
	const [draft, setDraft] = React.useState('');
	const [open, setOpen] = React.useState(false);

	// Recomputa sugestões apenas quando o popover está aberto. Sem essa guarda,
	// rajadas de interceptação (`requests` muda muitas vezes/s) reconstruiriam
	// a lista de facets em background, mesmo o usuário não estando vendo.
	// i18n.language entra nas deps porque os hints são traduzidos.
	// biome-ignore lint/correctness/useExhaustiveDependencies: i18n.language recalcula os hints ao trocar de idioma
	const suggestions = React.useMemo<FilterSuggestion[]>(
		() => (open ? buildSuggestions(draft, Object.values(requests)) : []),
		[draft, open, requests, i18n.language],
	);

	const focusInput = React.useCallback(() => {
		inputRef.current?.focus();
	}, []);

	const acceptSuggestion = React.useCallback(
		(suggestion: FilterSuggestion) => {
			// Sugestões "abre prefixo" (value vazio) só preenchem o draft sem criar chip,
			// permitindo ao usuário escolher um valor concreto.
			if (suggestion.apply.value === '' && suggestion.apply.field !== 'free') {
				setDraft(`${suggestion.apply.field}:`);
				setOpen(true);
				queueMicrotask(focusInput);
				return;
			}

			const newFilter: Filter = { id: crypto.randomUUID(), ...suggestion.apply };
			onFiltersChange([...filters, newFilter]);
			setDraft('');
			setOpen(false);
		},
		[filters, focusInput, onFiltersChange],
	);

	const removeFilter = React.useCallback(
		(id: string) => {
			onFiltersChange(filters.filter((f) => f.id !== id));
		},
		[filters, onFiltersChange],
	);

	const clearAll = React.useCallback(() => {
		onFiltersChange([]);
		setDraft('');
		focusInput();
	}, [focusInput, onFiltersChange]);

	const handleInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
		setDraft(event.target.value);
		setOpen(true);
	};

	const handlePopoverInteractOutside = React.useCallback((event: PopoverInteractOutsideEvent) => {
		const target = event.target;
		if (target instanceof Node && rootRef.current?.contains(target)) {
			event.preventDefault();
		}
	}, []);

	const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
		if (event.key === 'Backspace' && draft === '' && filters.length > 0) {
			event.preventDefault();
			const last = filters[filters.length - 1];
			if (last) removeFilter(last.id);
			return;
		}
		if (event.key === 'Enter') {
			event.preventDefault();
			const first = suggestions[0];
			if (first) acceptSuggestion(first);
			return;
		}
		if (event.key === 'Escape') {
			setOpen(false);
		}
	};

	const hasFilters = filters.length > 0;

	return (
		<div className="flex min-w-0 flex-1 flex-col gap-1 @[610px]:flex-row @[610px]:items-center">
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverAnchor asChild>
					{/* biome-ignore lint/a11y/noStaticElementInteractions: container delega clique ao input interno de filtro */}
					<div
						ref={rootRef}
						className={cn(
							'group relative flex max-h-24 overflow-auto min-h-7 min-w-0 flex-1 flex-wrap items-center gap-1 rounded-sm border bg-background px-2 py-0.5 text-xs',
							'focus-within:border-ring focus-within:ring-1 focus-within:ring-ring',
							hasFilters && 'border-primary/40',
						)}
						onClick={focusInput}
					>
						<LucideIcon
							name="filter"
							className={cn(
								'size-3.5 shrink-0 transition-colors',
								hasFilters ? 'text-primary' : 'text-muted-foreground',
							)}
						/>
						{filters.map((filter) => (
							<FilterChip key={filter.id} filter={filter} onRemove={removeFilter} />
						))}
						<input
							ref={inputRef}
							type="text"
							aria-label={t('filterBar.placeholder')}
							value={draft}
							onChange={handleInputChange}
							onFocus={() => setOpen(true)}
							onKeyDown={handleKeyDown}
							placeholder={hasFilters ? t('filterBar.addFilter') : t('filterBar.placeholder')}
							className="min-w-[10ch] flex-1 bg-transparent px-1 py-0.5 outline-hidden placeholder:text-muted-foreground"
						/>
						{hasFilters && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={(e) => {
									e.stopPropagation();
									clearAll();
								}}
								aria-label={t('filterBar.clear')}
								title={t('filterBar.clear')}
								className="h-5 px-1 text-xs text-muted-foreground hover:text-foreground"
							>
								<LucideIcon name="x" className="@[610px]:hidden" />
								<span className="hidden @[610px]:inline">{t('filterBar.clear')}</span>
							</Button>
						)}
					</div>
				</PopoverAnchor>
				<PopoverContent
					align="start"
					sideOffset={6}
					className="w-[min(640px,calc(100vw-2rem))] p-0"
					onOpenAutoFocus={(event) => event.preventDefault()}
					onInteractOutside={handlePopoverInteractOutside}
				>
					<Command shouldFilter={false}>
						<CommandList>
							{hasFilters && (
								<p className="px-3 pt-2 text-xs text-muted-foreground">
									{t('filterBar.combination')}
								</p>
							)}
							{suggestions.length === 0 ? (
								<div className="px-3 py-6 text-center text-sm text-muted-foreground">
									{t('filterBar.noSuggestions', { draft })}
								</div>
							) : (
								<CommandGroup
									heading={draft.length === 0 ? t('filterBar.suggestions') : t('filterBar.results')}
								>
									{suggestions.map((suggestion) => (
										<CommandItem
											key={suggestion.id}
											value={suggestion.id}
											onSelect={() => acceptSuggestion(suggestion)}
											className="flex items-center justify-between gap-3"
										>
											<span className="font-mono text-xs">{suggestion.display}</span>
											<span className="text-xs text-muted-foreground">{suggestion.hint}</span>
										</CommandItem>
									))}
								</CommandGroup>
							)}
						</CommandList>
					</Command>
				</PopoverContent>
			</Popover>
			<fieldset
				className="flex shrink-0 gap-0.5 text-xs text-muted-foreground"
				aria-label={t('filterBar.quick')}
			>
				{QUICK_FILTERS.map((quick) => {
					const matches = (filter: Filter) =>
						filter.field === quick.field &&
						filter.operator === quick.operator &&
						filter.value.toLowerCase() === quick.value;
					const active = filters.some(matches);
					const label =
						quick.field === 'duration'
							? t('filterBar.slow', { seconds: SLOW_THRESHOLD_MS / 1000 })
							: quick.value;
					return (
						<button
							key={quick.value}
							type="button"
							aria-pressed={active}
							className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-sm px-2 font-medium hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-accent aria-pressed:text-primary"
							onClick={() => {
								setOpen(false);
								onFiltersChange(
									active
										? filters.filter((filter) => !matches(filter))
										: [...filters, { id: crypto.randomUUID(), ...quick }],
								);
							}}
						>
							{quick.field === 'duration' && <LucideIcon name="timer" className="size-3.5" />}
							{label}
						</button>
					);
				})}
			</fieldset>
		</div>
	);
}
