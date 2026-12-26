import * as React from 'react';
import { useTranslation } from 'react-i18next';
import {
	type ColumnDef,
	type SortingState,
	type ColumnVisibilityState,
	flexRender,
	useTable,
} from '@tanstack/react-table';
import { ArrowDown, ArrowUp, Columns3 } from 'lucide-react';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { LucideIcon } from '@/components/ui/lucide-icon';
import { type RequestTableFeatures, requestTableFeatures } from './tableFeatures';
import type { RequestRow } from './columns';
import { getRequestTableLabels } from './tableLabels';
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

interface DataTableProps {
	columns: ColumnDef<RequestTableFeatures, RequestRow>[];
	data: RequestRow[];
	onSelect: (requestId: string) => void;
	onClearHistory?: () => void;
	selectedRowId?: string;
	filterSlot?: React.ReactNode;
	emptyHint?: string;
	pendingRowIds?: Set<string>;
}

// A largura útil muda ao abrir o inspetor ou recolher a navegação, mesmo sem
// resize da janela. Apenas escolhas explícitas substituem a disposição automática.
function useColumnLayout() {
	const container = React.useRef<HTMLDivElement>(null);
	const [width, setWidth] = React.useState<number | null>(null);
	const [overrides, setOverrides] = React.useState<ColumnVisibilityState>({});
	React.useLayoutEffect(() => {
		const element = container.current;
		if (!element) return;
		const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	const columnVisibility = React.useMemo(
		() => ({
			timestamp: width === null || width >= 590,
			duration: width === null || width >= 430,
			transferSize: width === null || width >= 710,
			tipo: width === null || width >= 860,
			requestType: width !== null && width >= 1080,
			mimeType: false,
			...overrides,
		}),
		[overrides, width],
	);
	return { container, columnVisibility, setOverrides, width };
}

export function DataTable({
	columns,
	data,
	onSelect,
	onClearHistory,
	selectedRowId,
	filterSlot,
	emptyHint,
	pendingRowIds,
}: DataTableProps) {
	const { t } = useTranslation('commandCenter');
	const columnLabels = getRequestTableLabels().columns;
	const columnLabel = (id: string) => columnLabels[id as keyof typeof columnLabels];
	const { container, columnVisibility, setOverrides, width } = useColumnLayout();
	const [sorting, setSorting] = React.useState<SortingState>([{ id: 'timestamp', desc: true }]);
	const [pagination, setPagination] = React.useState({ pageIndex: 0, pageSize: 30 });
	const scrollArea = React.useRef<HTMLDivElement>(null);

	// Ao acoplar o inspetor, a área da lista pode encolher e ocultar a seleção.
	React.useLayoutEffect(() => {
		const area = scrollArea.current;
		if (!area || selectedRowId === undefined) return;
		const observer = new ResizeObserver(() => {
			area.querySelector('tr[data-state="selected"]')?.scrollIntoView({
				block: 'nearest',
				inline: 'nearest',
			});
		});
		observer.observe(area);
		return () => observer.disconnect();
	}, [selectedRowId]);

	// Uma captura nova não deve tirar o usuário da página atual.
	const previousLengthRef = React.useRef(data.length);
	React.useEffect(() => {
		if (previousLengthRef.current > data.length) {
			setPagination((prev) => (prev.pageIndex === 0 ? prev : { ...prev, pageIndex: 0 }));
		}
		previousLengthRef.current = data.length;
	}, [data.length]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: rolar só ao mudar de página ou ordenação, nunca na chegada de tráfego
	React.useLayoutEffect(() => {
		if (scrollArea.current) scrollArea.current.scrollTop = 0;
	}, [pagination, sorting]);

	const table = useTable({
		data,
		columns,
		features: requestTableFeatures,
		getRowId: (row) => row.id,
		onSortingChange: setSorting,
		onPaginationChange: setPagination,
		autoResetPageIndex: false,
		state: { sorting, columnVisibility, pagination },
	});

	const rows = table.getRowModel().rows;
	// Escala linear comum às linhas visíveis. Zero e ausência não geram barras.
	let maxDuration = 0;
	for (const row of rows) {
		const duration = row.original.request.duration;
		if (duration !== undefined && duration > maxDuration) maxDuration = duration;
	}
	const visible = table.getVisibleLeafColumns();
	const columnWidth = (id: string, size: number) =>
		id === 'duration' && width !== null && width >= 880 ? size + 72 : size;
	const minWidth = visible.reduce(
		(sum, col) => sum + (col.id === 'url' ? 134 : columnWidth(col.id, col.getSize())),
		0,
	);

	const moveSelection = (event: React.KeyboardEvent<HTMLTableSectionElement>) => {
		if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		const current = (event.target as HTMLElement).closest('tr');
		if (!current) return;
		event.preventDefault();
		const next =
			event.key === 'ArrowDown' ? current.nextElementSibling : current.previousElementSibling;
		const button = next?.querySelector('button');
		button?.focus();
		button?.click();
	};

	return (
		<div ref={container} className="@container flex h-full min-h-0 min-w-0 flex-col">
			<div className="flex shrink-0 items-center gap-1 border-b bg-card px-2 py-1.5">
				{filterSlot}
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							variant="ghost"
							size="sm"
							className="h-7 shrink-0 gap-1.5 px-1.5 text-xs text-muted-foreground"
							aria-label={t('table.columnsMenu')}
							title={t('table.columnsMenu')}
						>
							<Columns3 aria-hidden="true" />
							<span className="hidden @[760px]:inline">{t('table.columnsMenu')}</span>
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						{table
							.getAllLeafColumns()
							.filter((column) => column.getCanHide())
							.map((column) => (
								<DropdownMenuCheckboxItem
									key={column.id}
									checked={column.getIsVisible()}
									onCheckedChange={(value) =>
										setOverrides((previous) => ({ ...previous, [column.id]: value }))
									}
								>
									{columnLabel(column.id)}
								</DropdownMenuCheckboxItem>
							))}
						<DropdownMenuSeparator />
						<DropdownMenuItem onSelect={() => setOverrides({})}>
							{t('table.autoColumns')}
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
				{onClearHistory && (
					<Button
						variant="ghost"
						size="icon"
						aria-label={t('table.clearHistory')}
						title={t('table.clearHistory')}
						onClick={onClearHistory}
						className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
					>
						<LucideIcon name="trash" />
					</Button>
				)}
			</div>
			<div
				className="data-table-container min-h-0 flex-1 overflow-auto scroll-pt-8"
				ref={scrollArea}
			>
				<table
					className="w-full table-fixed border-separate border-spacing-0 text-xs tabular-nums"
					style={{ minWidth, '--max-duration': maxDuration } as React.CSSProperties}
				>
					<TableHeader className="sticky top-0 z-10 bg-muted">
						{table.getHeaderGroups().map((group) => (
							<TableRow key={group.id} className="hover:bg-transparent">
								{group.headers.map(({ id, column }) => {
									const sorted = column.getIsSorted();
									const Arrow = sorted === 'desc' ? ArrowDown : ArrowUp;
									const right = id === 'duration' || id === 'transferSize';
									return (
										<TableHead
											key={id}
											style={{
												width: id === 'url' ? undefined : columnWidth(id, column.getSize()),
											}}
											aria-sort={
												sorted ? (sorted === 'desc' ? 'descending' : 'ascending') : undefined
											}
											className="h-7 border-r border-b px-0 last:border-r-0"
										>
											<button
												type="button"
												className={cn(
													'flex h-full w-full cursor-pointer items-center gap-1 px-2 hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
													right && 'justify-end',
													sorted && 'text-foreground',
												)}
												onClick={() => column.toggleSorting(sorted === 'asc')}
												aria-label={columnLabel(id)}
												title={id === 'duration' ? t('table.durationScale') : columnLabel(id)}
											>
												{id === 'statusCode' ? t('filterFields.status') : columnLabel(id)}
												{sorted && (
													<Arrow aria-hidden="true" className="size-3 shrink-0 text-primary" />
												)}
											</button>
										</TableHead>
									);
								})}
							</TableRow>
						))}
					</TableHeader>
					<TableBody onKeyDown={moveSelection}>
						{rows.map((row) => (
							<TableRow
								key={row.id}
								data-state={row.id === selectedRowId ? 'selected' : undefined}
								data-pending={pendingRowIds?.has(row.id) ? 'true' : undefined}
								className="cursor-pointer even:bg-card/50 hover:bg-muted data-[pending=true]:bg-warning/10 data-[state=selected]:bg-accent data-[state=selected]:[&>td:first-child]:border-l-primary data-[pending=true]:[&>td:first-child]:border-l-warning"
								onClick={(event) => {
									event.currentTarget.querySelector('button')?.focus({ preventScroll: true });
									onSelect(row.id);
								}}
							>
								{row.getVisibleCells().map((cell) => (
									<TableCell
										key={cell.id}
										className={cn(
											'h-7 truncate border-b border-border/50 px-2 py-0.5 first:border-l-2 first:border-l-transparent',
											cell.column.id === 'transferSize' && 'text-right',
										)}
									>
										{flexRender(cell.column.columnDef.cell, cell.getContext())}
									</TableCell>
								))}
							</TableRow>
						))}
						{rows.length === 0 && (
							<TableRow className="hover:bg-transparent">
								<TableCell colSpan={visible.length} className="py-12 text-center">
									<LucideIcon
										name="activity"
										className="mx-auto mb-3 size-6 text-muted-foreground"
									/>
									<div className="text-sm font-medium">{t('table.noResults')}</div>
									<p className="mx-auto mt-1 max-w-xs text-xs text-muted-foreground">{emptyHint}</p>
								</TableCell>
							</TableRow>
						)}
					</TableBody>
				</table>
			</div>
			<div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 border-t bg-card px-2 py-1 text-xs text-muted-foreground tabular-nums">
				<span>{t('table.resultsCount', { count: data.length })}</span>
				<div className="ml-auto flex items-center gap-1">
					<label className="flex items-center gap-2">
						<span className="hidden @[660px]:inline">{t('table.rowsPerPage')}</span>
						<select
							aria-label={t('table.rowsPerPage')}
							className="h-6 rounded-sm border bg-background px-1"
							value={pagination.pageSize}
							onChange={(e) => table.setPageSize(Number(e.target.value))}
						>
							{[5, 10, 20, 30, 40, 50].map((size) => (
								<option key={size} value={size}>
									{size}
								</option>
							))}
						</select>
					</label>
					{table.getPageCount() > 1 && (
						<>
							<Button
								variant="ghost"
								size="icon"
								className="size-6"
								onClick={() => table.setPageIndex(0)}
								disabled={!table.getCanPreviousPage()}
								aria-label={t('table.firstPage')}
							>
								<LucideIcon name="chevrons-left" />
							</Button>
							<Button
								variant="ghost"
								size="icon"
								className="size-6"
								onClick={() => table.previousPage()}
								disabled={!table.getCanPreviousPage()}
								aria-label={t('table.previousPage')}
							>
								<LucideIcon name="chevron-left" />
							</Button>
							<input
								aria-label={t('table.page')}
								className="h-6 w-14 rounded-sm border bg-background text-center"
								type="number"
								min={1}
								max={table.getPageCount()}
								value={pagination.pageIndex + 1}
								onChange={(e) => {
									const page = e.target.valueAsNumber;
									if (Number.isInteger(page) && page > 0 && page <= table.getPageCount())
										table.setPageIndex(page - 1);
								}}
							/>
							<span>{t('table.pageOf', { total: table.getPageCount() })}</span>
							<Button
								variant="ghost"
								size="icon"
								className="size-6"
								onClick={() => table.nextPage()}
								disabled={!table.getCanNextPage()}
								aria-label={t('table.nextPage')}
							>
								<LucideIcon name="chevron-right" />
							</Button>
							<Button
								variant="ghost"
								size="icon"
								className="size-6"
								onClick={() => table.setPageIndex(table.getPageCount() - 1)}
								disabled={!table.getCanNextPage()}
								aria-label={t('table.lastPage')}
							>
								<LucideIcon name="chevrons-right" />
							</Button>
						</>
					)}
				</div>
			</div>
		</div>
	);
}
