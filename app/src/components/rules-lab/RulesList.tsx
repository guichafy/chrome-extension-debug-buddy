import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { LucideIcon } from '@/components/ui/lucide-icon';
import { Table, TableBody, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import type { Rule, RuleStage } from '@/types/rules';
import { RuleTableRow } from './RuleTableRow';

const PAGE_SIZE = 10;

export type StageFilter = 'all' | RuleStage;

interface RulesListProps {
	rules: Rule[];
	totalCount: number;
	orderById: Map<string, number>;
	unreachableIds?: ReadonlySet<string>;
	stageFilter?: StageFilter;
	onStageFilterChange?: (value: StageFilter) => void;
	onEdit: (rule: Rule) => void;
	onRemove: (id: string) => void;
	onDuplicate: (rule: Rule) => void;
	onToggle: (id: string) => void;
	canReorder?: boolean;
	onReorder?: (fromId: string, toId: string, position: 'before' | 'after') => void;
	onMove?: (id: string, direction: 'up' | 'down') => void;
}

const EMPTY_UNREACHABLE: ReadonlySet<string> = new Set();

export function RulesList({
	rules,
	totalCount,
	orderById,
	unreachableIds = EMPTY_UNREACHABLE,
	stageFilter = 'all',
	onStageFilterChange,
	onEdit,
	onRemove,
	onDuplicate,
	onToggle,
	canReorder = false,
	onReorder,
	onMove,
}: RulesListProps) {
	const { t } = useTranslation(['rulesLab', 'rules']);
	const [page, setPage] = useState(0);
	const [draggingId, setDraggingId] = useState<string | null>(null);

	const totalPages = Math.max(1, Math.ceil(rules.length / PAGE_SIZE));

	useEffect(() => {
		setPage((p) => Math.min(p, totalPages - 1));
	}, [totalPages]);

	const visible = useMemo(() => {
		if (rules.length <= PAGE_SIZE) return rules;
		const start = page * PAGE_SIZE;
		return rules.slice(start, start + PAGE_SIZE);
	}, [rules, page]);

	const stageFilterActive = stageFilter !== 'all';

	if (rules.length === 0) {
		return (
			<div className="px-6 py-10 text-center text-sm text-muted-foreground">
				{t('list.noMatches')}
			</div>
		);
	}

	const showingFrom = page * PAGE_SIZE + 1;
	const showingTo = Math.min(rules.length, page * PAGE_SIZE + visible.length);
	const showPagination = rules.length > PAGE_SIZE;

	const getOrder = (id: string) => {
		const order = orderById.get(id);
		if (order === undefined) throw new Error(`Missing order for rule ${id}`);
		return order;
	};

	const handleStageSelect = (value: StageFilter) => {
		onStageFilterChange?.(value);
	};

	return (
		<div className="@container/rules flex flex-col">
			{canReorder && (
				<div
					className="flex items-center gap-1.5 border-b bg-muted/30 px-4 py-1.5 text-[11px] text-muted-foreground"
					data-testid="rules-reorder-hint"
				>
					<LucideIcon name="grip-vertical" className="h-3 w-3" />
					{t('list.reorderHint')}
				</div>
			)}
			<Table
				data-testid="rules-table"
				className="table-fixed [&_td]:px-2 [&_th]:px-2 @max-[920px]/rules:[&_tr]:grid @max-[920px]/rules:[&_tr]:grid-cols-[44px_52px_1fr_1fr] @max-[920px]/rules:[&_tr]:items-center @max-[920px]/rules:[&_tr>*]:w-auto @max-[920px]/rules:[&_tr>*]:min-w-0 @max-[920px]/rules:[&_th]:content-center"
			>
				<TableHeader className="bg-muted">
					<TableRow className="hover:bg-transparent">
						<TableHead className="h-7 w-14 text-center text-xs font-medium">
							{t('list.columns.order')}
						</TableHead>
						<TableHead className="h-7 w-16 text-xs font-medium">
							{t('list.columns.status')}
						</TableHead>
						<TableHead className="h-7 w-28 text-xs font-medium">
							<div className="flex items-center gap-1">
								<span>{t('list.columns.stage')}</span>
								<DropdownMenu>
									<DropdownMenuTrigger asChild>
										<Button
											type="button"
											variant="ghost"
											size="icon"
											className={cn('h-5 w-5', stageFilterActive && 'text-primary')}
											aria-label={t('list.filterByStage')}
											data-testid="stage-filter-trigger"
											data-active={stageFilterActive || undefined}
										>
											<LucideIcon name="filter" className="h-3 w-3" />
										</Button>
									</DropdownMenuTrigger>
									<DropdownMenuContent align="start" className="w-40">
										<DropdownMenuLabel className="text-[11px] uppercase tracking-wide text-muted-foreground">
											{t('list.columns.stage')}
										</DropdownMenuLabel>
										<DropdownMenuSeparator />
										<DropdownMenuCheckboxItem
											checked={stageFilter === 'all'}
											onSelect={(event) => {
												event.preventDefault();
												handleStageSelect('all');
											}}
											className="text-xs"
											data-testid="stage-filter-option-all"
										>
											{t('list.stageAll')}
										</DropdownMenuCheckboxItem>
										<DropdownMenuCheckboxItem
											checked={stageFilter === 'request'}
											onSelect={(event) => {
												event.preventDefault();
												handleStageSelect('request');
											}}
											className="text-xs"
											data-testid="stage-filter-option-request"
										>
											{t('rules:stages.request')}
										</DropdownMenuCheckboxItem>
										<DropdownMenuCheckboxItem
											checked={stageFilter === 'response'}
											onSelect={(event) => {
												event.preventDefault();
												handleStageSelect('response');
											}}
											className="text-xs"
											data-testid="stage-filter-option-response"
										>
											{t('rules:stages.response')}
										</DropdownMenuCheckboxItem>
									</DropdownMenuContent>
								</DropdownMenu>
							</div>
						</TableHead>
						<TableHead className="h-7 w-28 text-xs font-medium">{t('list.columns.type')}</TableHead>
						<TableHead className="h-7 text-xs font-medium @max-[920px]/rules:sr-only">
							{t('list.columns.matcher')}
						</TableHead>
						<TableHead className="h-7 text-xs font-medium @max-[920px]/rules:sr-only">
							{t('list.columns.action')}
						</TableHead>
						<TableHead className="hidden h-7 w-28 text-xs font-medium @[920px]/rules:table-cell">
							{t('list.columns.updated')}
						</TableHead>
						<TableHead className="h-7 w-28 text-right text-xs font-medium @max-[920px]/rules:sr-only">
							{t('list.columns.actions')}
						</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{visible.map((rule) => (
						<RuleTableRow
							key={rule.id}
							rule={rule}
							order={getOrder(rule.id)}
							isUnreachable={unreachableIds.has(rule.id)}
							onEdit={onEdit}
							onRemove={onRemove}
							onDuplicate={onDuplicate}
							onToggle={onToggle}
							canReorder={canReorder}
							draggingId={draggingId}
							onReorderDragStart={(id) => setDraggingId(id)}
							onReorderDrop={(toId, position) => {
								if (draggingId && draggingId !== toId) {
									onReorder?.(draggingId, toId, position);
								}
								setDraggingId(null);
							}}
							onReorderEnd={() => setDraggingId(null)}
							onMove={onMove}
						/>
					))}
				</TableBody>
			</Table>

			<div className="flex items-center justify-between border-t px-4 py-2.5 text-[11px] text-muted-foreground">
				<span>
					{showPagination
						? t('list.showing', { from: showingFrom, to: showingTo, total: rules.length })
						: t('list.shownOfTotal', { shown: rules.length, total: totalCount })}
				</span>

				{showPagination && (
					<div className="flex items-center gap-1">
						<Button
							variant="ghost"
							size="icon"
							className="h-7 w-7"
							disabled={page === 0}
							onClick={() => setPage((p) => Math.max(0, p - 1))}
							aria-label={t('list.previousPage')}
						>
							<LucideIcon name="chevron-left" className="h-3.5 w-3.5" />
						</Button>
						<span className="px-1.5">
							{page + 1} / {totalPages}
						</span>
						<Button
							variant="ghost"
							size="icon"
							className="h-7 w-7"
							disabled={page >= totalPages - 1}
							onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
							aria-label={t('list.nextPage')}
						>
							<LucideIcon name="chevron-right" className="h-3.5 w-3.5" />
						</Button>
					</div>
				)}
			</div>
		</div>
	);
}

export default RulesList;
