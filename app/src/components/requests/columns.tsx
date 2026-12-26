import type { RequestTableFeatures } from './tableFeatures';
import type { ColumnDef } from '@tanstack/react-table';
import { LucideIcon } from '@/components/ui/lucide-icon';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import type { InterceptedResponse } from '@/types/intercepted';
import {
	compareDurations,
	formatDuration,
	formatDurationWithMock,
	getDurationColorClass,
} from './duration';
import { getTransferSizeTooltip } from './transferSize';
import { formatBytes } from '@/components/layout/networkMetricsFormat';
import { getAppliedTypeBadgeMeta, getAppliedTypes } from '@/lib/appliedType';
import { REQUEST_STATE_LABELS } from '@/types/filters';
import { getRequestTableLabels } from './tableLabels';

export type RequestRow = {
	id: string;
	request: InterceptedResponse;
};

export function RequestStatus({ request }: { request: InterceptedResponse }) {
	const { status, statusText, captureError, isWaiting } = request;
	if (isWaiting && !status) {
		return <span className="text-warning">{REQUEST_STATE_LABELS.pending}</span>;
	}
	if (captureError && !status) {
		return (
			<span className="text-destructive" title={captureError}>
				{REQUEST_STATE_LABELS.failed}
			</span>
		);
	}
	if (typeof status !== 'number') return getRequestTableLabels().statusMissing;
	const tone =
		status >= 400 || captureError || status === 0
			? 'text-destructive'
			: status >= 300
				? 'text-primary'
				: 'text-foreground';
	return (
		<span className={`inline-flex items-center gap-1.5 tabular-nums ${tone}`} title={statusText}>
			<span
				aria-hidden="true"
				className={
					status >= 200 && status < 300 && !captureError
						? 'size-1.5 rounded-full bg-success'
						: 'size-1.5 rounded-full bg-current'
				}
			/>
			{status}
		</span>
	);
}

export function formatRequestTime(timestamp: number) {
	const date = new Date(timestamp);
	return (
		[date.getHours(), date.getMinutes(), date.getSeconds()]
			.map((value) => String(value).padStart(2, '0'))
			.join(':') +
		'.' +
		String(date.getMilliseconds()).padStart(3, '0')
	);
}

export const columns: ColumnDef<RequestTableFeatures, RequestRow>[] = [
	{
		id: 'timestamp',
		accessorFn: ({ request }) => request.timestamp,
		sortFn: 'basic',
		cell: ({ row }) => (
			<span className="font-mono text-muted-foreground">
				{formatRequestTime(row.original.request.timestamp)}
			</span>
		),
		size: 110,
	},
	{
		id: 'method',
		accessorFn: ({ request }) => request.method,
		sortFn: 'text',
		sortUndefined: 'last',
		cell: ({ row }) => {
			const method = row.original.request.method;
			return (
				<span className="font-mono font-semibold" title={method}>
					{method === undefined ? getRequestTableLabels().methodMissing : method}
				</span>
			);
		},
		size: 78,
	},
	{
		id: 'statusCode',
		accessorFn: ({ request }) => request.status,
		sortFn: 'basic',
		sortUndefined: 'last',
		cell: ({ row }) => <RequestStatus request={row.original.request} />,
		size: 86,
	},
	{
		id: 'url',
		accessorFn: ({ request }) => request.url,
		enableHiding: false,
		sortFn: 'text',
		cell: ({ row }) => {
			const { url } = row.original.request;
			// Separar só para apresentação, sem normalizar escapes nem a query capturada.
			const authority = url.match(/^https?:\/\/[^/?#]+/i)?.[0];
			return (
				<button
					type="button"
					title={url}
					aria-label={url}
					className="block w-full cursor-pointer truncate text-left font-mono focus-visible:outline-2 focus-visible:outline-ring"
				>
					{authority && url.length > authority.length ? (
						<>
							<span className="block truncate text-muted-foreground @[590px]:inline">
								{authority}
							</span>
							<span className="block truncate @[590px]:inline">{url.slice(authority.length)}</span>
						</>
					) : (
						url
					)}
				</button>
			);
		},
	},
	{
		id: 'tipo',
		accessorFn: ({ request }) => getAppliedTypes(request)[0],
		sortFn: 'text',
		cell: ({ row }) => {
			const { id, request } = row.original;
			const labels = getRequestTableLabels();
			const types = getAppliedTypes(request);
			return (
				<div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
					{types.map((type) => {
						const label = labels.appliedTypes[type];
						return (
							<span
								key={type}
								title={label}
								role="img"
								aria-label={label}
								data-testid={`applied-type-badge-${type}-${id}`}
								className="inline-flex max-w-full items-center gap-1.5"
							>
								<LucideIcon
									name={getAppliedTypeBadgeMeta(type).iconName}
									className="size-3.5 shrink-0"
								/>
								{types.length === 1 && !request.editedAtRuntime && (
									<span className="truncate">{label}</span>
								)}
							</span>
						);
					})}
					{request.editedAtRuntime && (
						<span
							title={labels.editedAtRuntime}
							role="img"
							aria-label={labels.editedAtRuntime}
							data-testid={`edited-runtime-badge-${id}`}
						>
							<LucideIcon name="edit" className="size-3.5 text-primary" />
						</span>
					)}
				</div>
			);
		},
		size: 136,
	},
	{
		id: 'requestType',
		accessorFn: ({ request }) => request.type,
		sortFn: 'text',
		cell: ({ row }) => (
			<span title={row.original.request.type} className="text-muted-foreground">
				{row.original.request.type}
			</span>
		),
		size: 118,
	},
	{
		id: 'mimeType',
		accessorFn: ({ request }) => request.mimeType,
		sortFn: 'text',
		sortUndefined: 'last',
		cell: ({ row }) => {
			const { mimeType } = row.original.request;
			return (
				<span title={mimeType} className="text-muted-foreground">
					{mimeType === undefined ? getRequestTableLabels().noContentType : mimeType}
				</span>
			);
		},
		size: 160,
	},
	{
		id: 'transferSize',
		accessorFn: ({ request }) => request.networkTiming?.transferSize,
		sortUndefined: 'last',
		sortFn: 'basic',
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
		size: 94,
	},
	{
		id: 'duration',
		accessorFn: ({ request }) => request.duration,
		sortUndefined: false,
		sortFn: (a, b) => compareDurations(a.original.request.duration, b.original.request.duration),
		cell: ({ row }) => {
			const { duration, mockLatencyMs } = row.original.request;
			return (
				<div
					className={`flex items-center justify-end gap-2 font-mono ${getDurationColorClass(duration)}`}
					title={formatDurationWithMock(duration, mockLatencyMs)}
				>
					{formatDuration(duration)}
					<span className="hidden h-1 w-16 shrink-0 bg-muted @[880px]:block" aria-hidden="true">
						{duration !== undefined && duration > 0 && (
							<span
								className="block h-full bg-current opacity-75"
								style={{ width: `calc(${duration} * 100% / var(--max-duration))` }}
							/>
						)}
					</span>
				</div>
			);
		},
		size: 94,
	},
];
