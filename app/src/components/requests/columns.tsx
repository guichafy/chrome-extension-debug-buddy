'use client';

import type { ColumnDef } from '@tanstack/react-table';
import { ArrowUpDown, MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { LucideIcon } from '@/components/ui/lucide-icon';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { InterceptedResponse } from '../../types/intercepted';
import { compareDurations, formatDurationWithMock, getDurationColorClass } from './duration';
import { getTransferSizeTooltip } from './transferSize';
import { formatBytes } from '@/components/layout/networkMetricsFormat';
import { getRequestState } from '@/lib/requestState';
import { getAppliedTypeBadgeMeta, getAppliedTypes } from '@/lib/appliedType';
import { cn } from '@/lib/utils';

import type { RequestTableFeatures } from './tableFeatures';
import { getRequestTableLabels } from './tableLabels';

// Tipo para representar uma requisição
export type RequestRow = {
	id: string;
	request: InterceptedResponse;
};

// Largura fixa da coluna URL (px). Single source of truth — usada tanto no
// `size` da column quanto no `maxWidth` inline do span filho, garantindo
// que o `truncate` use exatamente a largura da TD.
const URL_COLUMN_WIDTH = 500;

// `accessorKey` nas colunas abaixo serve só de ID: os campos ficam em
// `row.request`, então o valor lido pela tabela é sempre `undefined`. Com o
// `sortUndefined` padrão, o TanStack trata duas linhas `undefined` como empate e
// nem chama o `sortFn`. `sortUndefined: false` deixa a decisão com o comparador.
export const columns: ColumnDef<RequestTableFeatures, RequestRow>[] = [
	// Coluna "Tipo" (primeira da tabela): exibe os tipos de regra efetivamente
	// aplicados (Proxy/Mock/Transform/Breakpoint/Latência). Pode haver mais de
	// um por request (ex: Mock+Latência) — badges icon-only + tooltip preservam
	// a largura. O badge "editada" entra aqui também, no mesmo padrão visual,
	// já que a coluna Estado foi removida (redundante com Status Code).
	{
		id: 'tipo',
		accessorFn: (row) => getAppliedTypes(row.request)[0],
		header: ({ column }) => {
			return (
				<Button
					variant="ghost"
					onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
					className="pl-0"
				>
					{getRequestTableLabels().columns.tipo}
					<ArrowUpDown className="ml-2 h-4 w-4" />
				</Button>
			);
		},
		sortFn: (rowA, rowB) => {
			const a = getAppliedTypes(rowA.original.request)[0];
			const b = getAppliedTypes(rowB.original.request)[0];
			return (a ?? 'proxy').localeCompare(b ?? 'proxy');
		},
		cell: ({ row }) => {
			const request = row.original.request;
			const types = getAppliedTypes(request);
			const labels = getRequestTableLabels();
			return (
				<TooltipProvider delayDuration={150}>
					<div className="flex flex-wrap items-center gap-1">
						{types.map((type) => {
							const meta = getAppliedTypeBadgeMeta(type);
							const label = labels.appliedTypes[type];
							return (
								<Tooltip key={type}>
									<TooltipTrigger asChild>
										<Badge
											variant={meta.variant}
											aria-label={label}
											data-testid={`applied-type-badge-${type}-${row.original.id}`}
											className={cn(
												'text-xs whitespace-nowrap inline-flex items-center justify-center px-1.5 py-0.5',
												meta.colorClass,
											)}
										>
											<LucideIcon name={meta.iconName} className="h-3 w-3" />
											<span className="sr-only">{label}</span>
										</Badge>
									</TooltipTrigger>
									<TooltipContent>{label}</TooltipContent>
								</Tooltip>
							);
						})}
						{request.editedAtRuntime === true && (
							<Tooltip>
								<TooltipTrigger asChild>
									<Badge
										variant="outline"
										aria-label={labels.editedAtRuntime}
										data-testid={`edited-runtime-badge-${row.original.id}`}
										className="text-xs whitespace-nowrap inline-flex items-center justify-center px-1.5 py-0.5 border-info/40 text-info"
									>
										<LucideIcon name="edit" className="h-3 w-3" />
										<span className="sr-only">{labels.editedAtRuntime}</span>
									</Badge>
								</TooltipTrigger>
								<TooltipContent>{labels.editedAtRuntime}</TooltipContent>
							</Tooltip>
						)}
					</div>
				</TooltipProvider>
			);
		},
		size: 60,
	},
	{
		accessorKey: 'timestamp',
		header: ({ column }) => {
			return (
				<Button
					variant="ghost"
					onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
					className="pl-0"
				>
					{getRequestTableLabels().columns.timestamp}
					<ArrowUpDown className="ml-2 h-4 w-4" />
				</Button>
			);
		},
		sortUndefined: false,
		sortFn: (rowA, rowB) => {
			const timestampA = rowA.original.request.timestamp;
			const timestampB = rowB.original.request.timestamp;
			return timestampA - timestampB;
		},
		cell: ({ row }) => {
			const request = row.original.request;
			const date = new Date(request.timestamp);
			// Formatação personalizada para incluir milissegundos
			const hours = date.getHours().toString().padStart(2, '0');
			const minutes = date.getMinutes().toString().padStart(2, '0');
			const seconds = date.getSeconds().toString().padStart(2, '0');
			const milliseconds = date.getMilliseconds().toString().padStart(3, '0');

			return (
				<span className="text-xs text-muted-foreground whitespace-nowrap">
					{`${hours}:${minutes}:${seconds}.${milliseconds}`}
				</span>
			);
		},
		size: 120,
	},
	{
		accessorKey: 'duration',
		header: ({ column }) => {
			return (
				<Button
					variant="ghost"
					onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
					className="pl-0"
				>
					{getRequestTableLabels().columns.duration}
					<ArrowUpDown className="ml-2 h-4 w-4" />
				</Button>
			);
		},
		sortUndefined: false,
		sortFn: (rowA, rowB) => {
			return compareDurations(rowA.original.request.duration, rowB.original.request.duration);
		},
		cell: ({ row }) => {
			const duration = row.original.request.duration;
			const mockLatencyMs = row.original.request.mockLatencyMs;
			const colorClass = getDurationColorClass(duration);
			return (
				<span className={`text-xs font-medium ${colorClass} whitespace-nowrap`}>
					{formatDurationWithMock(duration, mockLatencyMs)}
				</span>
			);
		},
		size: 80,
	},
	{
		// Coluna 'transferSize' — bytes baixados via rede (CDP encodedDataLength).
		// Quando o request veio do cache OU é mock OU não passou por Network domain,
		// transferSize é undefined — mostramos "—" (regra de no-fallback).
		// O sort é numérico explícito; undefined vai pro fim.
		id: 'transferSize',
		accessorFn: (row) => row.request.networkTiming?.transferSize,
		header: ({ column }) => {
			return (
				<Button
					variant="ghost"
					onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
					className="pl-0"
				>
					{getRequestTableLabels().columns.transferSize}
					<ArrowUpDown className="ml-2 h-4 w-4" />
				</Button>
			);
		},
		sortFn: (rowA, rowB) => {
			const a = rowA.original.request.networkTiming?.transferSize;
			const b = rowB.original.request.networkTiming?.transferSize;
			if (a === undefined && b === undefined) return 0;
			if (a === undefined) return 1; // undefined sempre no fim, indep. de direção
			if (b === undefined) return -1;
			return a - b;
		},
		cell: ({ row }) => {
			const request = row.original.request;
			const ts = request.networkTiming?.transferSize;
			const tooltip = getTransferSizeTooltip(request);
			const span = (
				<span className="font-mono tabular-nums text-xs text-muted-foreground whitespace-nowrap">
					{ts === undefined ? '—' : formatBytes(ts)}
				</span>
			);
			if (tooltip === undefined) return span;
			return (
				<TooltipProvider delayDuration={150}>
					<Tooltip>
						<TooltipTrigger asChild>
							<span
								className="cursor-help underline decoration-dotted decoration-muted-foreground/40 underline-offset-4"
								data-testid={`transfer-size-tooltip-${row.original.id}`}
							>
								{span}
							</span>
						</TooltipTrigger>
						<TooltipContent>{tooltip}</TooltipContent>
					</Tooltip>
				</TooltipProvider>
			);
		},
		size: 90,
	},
	{
		accessorKey: 'method',
		header: ({ column }) => {
			return (
				<Button
					variant="ghost"
					onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
					className="pl-0"
				>
					{getRequestTableLabels().columns.method}
					<ArrowUpDown className="ml-2 h-4 w-4" />
				</Button>
			);
		},
		sortUndefined: false,
		sortFn: (rowA, rowB) => {
			const methodA = rowA.original.request.method ?? '';
			const methodB = rowB.original.request.method ?? '';
			return methodA.localeCompare(methodB);
		},
		cell: ({ row }) => {
			const request = row.original.request;
			return (
				<span className="font-medium whitespace-nowrap">
					{request.method ?? getRequestTableLabels().methodMissing}
				</span>
			);
		},
		size: 80,
	},
	{
		accessorKey: 'url',
		header: ({ column }) => {
			return (
				<Button
					variant="ghost"
					onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
					className="pl-0"
				>
					{getRequestTableLabels().columns.url}
					<ArrowUpDown className="ml-2 h-4 w-4" />
				</Button>
			);
		},
		sortUndefined: false,
		sortFn: (rowA, rowB) => {
			const urlA = rowA.original.request.url.toLowerCase();
			const urlB = rowB.original.request.url.toLowerCase();
			return urlA.localeCompare(urlB);
		},
		cell: ({ row }) => {
			const request = row.original.request;
			// Combina estado (failed/modified pintam border) e mock (border
			// primary). Pending tem o halo respirando da linha no data-table,
			// então não precisa de border aqui. Uso `isMocked` direto em vez
			// de derivar `getAppliedTypes(...).includes('mock')` — evita uma
			// chamada redundante por linha.
			const state = getRequestState(request);
			let borderClass = '';
			if (state === 'failed') {
				borderClass = 'border-l-2 border-l-destructive pl-2';
			} else if (state === 'modified') {
				borderClass = 'border-l-2 border-l-info pl-2';
			} else if (request.isMocked === true) {
				borderClass = 'border-l-2 border-l-primary pl-2';
			}
			return (
				<span className={cn('truncate block', borderClass)} style={{ maxWidth: URL_COLUMN_WIDTH }}>
					{request.url}
				</span>
			);
		},
		size: URL_COLUMN_WIDTH,
	},
	{
		accessorKey: 'statusCode',
		header: ({ column }) => {
			return (
				<Button
					variant="ghost"
					onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
					className="pl-0"
				>
					{getRequestTableLabels().columns.statusCode}
					<ArrowUpDown className="ml-2 h-4 w-4" />
				</Button>
			);
		},
		sortUndefined: false,
		sortFn: (rowA, rowB) => {
			const statusA = rowA.original.request.status;
			const statusB = rowB.original.request.status;
			if (typeof statusA !== 'number' && typeof statusB !== 'number') return 0;
			if (typeof statusA !== 'number') return 1;
			if (typeof statusB !== 'number') return -1;
			return statusA - statusB;
		},
		cell: ({ row }) => {
			const request = row.original.request;
			return (
				<span className="whitespace-nowrap">
					{typeof request.status === 'number'
						? request.status
						: getRequestTableLabels().statusMissing}{' '}
					{request.statusText}
				</span>
			);
		},
		size: 120,
	},
	{
		accessorKey: 'requestType',
		header: () => getRequestTableLabels().columns.requestType,
		cell: ({ row }) => {
			const request = row.original.request;
			return <span className="whitespace-nowrap">{request.type}</span>;
		},
		size: 80,
	},
	{
		accessorKey: 'mimeType',
		header: () => getRequestTableLabels().columns.mimeType,
		cell: ({ row }) => {
			const request = row.original.request;
			return (
				<span className="text-xs text-muted-foreground whitespace-nowrap">
					{request.mimeType ?? getRequestTableLabels().noContentType}
				</span>
			);
		},
		size: 100,
	},
	{
		id: 'actions',
		cell: ({ row, table }) => {
			const requestId = row.original.id;
			// Acessar as funções através do meta do table
			const { onSelect } = table.options.meta as { onSelect: (requestId: string) => void };
			const labels = getRequestTableLabels();

			return (
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button variant="ghost" className="h-8 w-8 p-0">
							<span className="sr-only">{labels.openMenu}</span>
							<MoreHorizontal className="h-4 w-4" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						<DropdownMenuLabel>{labels.actionsMenu}</DropdownMenuLabel>
						<DropdownMenuItem onClick={() => onSelect(requestId)}>
							{labels.viewDetails}
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			);
		},
		size: 50,
	},
];
