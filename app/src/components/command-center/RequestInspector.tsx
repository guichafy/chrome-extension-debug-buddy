import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { type ReactNode, useState } from 'react';
import { formatRequestTime, RequestStatus } from '@/components/requests/columns';
import { formatBytes } from '@/components/layout/networkMetricsFormat';
import { getTransferSizeTooltip } from '@/components/requests/transferSize';
import { getAppliedTypes } from '@/lib/appliedType';
import { APPLIED_TYPE_LABELS } from '@/types/filters';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LucideIcon } from '@/components/ui/lucide-icon';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { InterceptedResponse } from '@/types/intercepted';
import type { Action, ActionType, Rule } from '@/types/rules';
import { findMatchingRuleAction } from '@/domain/ruleMatching';
import { formatDuration } from '@/components/requests/duration';
import { buildReplayView } from '@/lib/replayHistory';
import { getActionVisuals } from '@/components/rules-lab/ruleVisuals';
import { BodyViewer } from './BodyViewer';
import { ModificationsView } from './ModificationsView';

interface RequestInspectorProps {
	dockControl?: ReactNode;
	request: InterceptedResponse | null;
	requestId: string | null;
	onCreateRule: (request: InterceptedResponse, requestId: string, actionType: ActionType) => void;
	onOpenInRulesLab: (ruleId: string) => void;
	onClose: () => void;
	rules: Rule[];
}

export function RequestInspector({
	dockControl,
	request,
	requestId,
	onCreateRule,
	onOpenInRulesLab,
	onClose,
	rules,
}: RequestInspectorProps) {
	const { t } = useTranslation(['commandCenter', 'common']);
	const [preferredTab, setPreferredTab] = useState('overview');
	if (!request || !requestId) {
		return (
			<aside className="flex h-full items-center justify-center border-l p-6 text-sm text-muted-foreground">
				{t('inspector.empty')}
			</aside>
		);
	}

	const responseHeaders = request.response?.headers ?? request.headers;
	const requestHeaders = request.request?.headers;
	const responseBody =
		request.response && 'body' in request.response ? request.response.body : request.body;
	const isPending = request.isWaiting === true;
	const hasModifications = Boolean(request.requestModified || request.responseModified);

	// Quando o request foi pausado por uma regra breakpoint, localizamos a regra
	// que casou para exibir sua descrição logo no topo do inspector. Sem fallback
	// silencioso: se nenhuma regra casar (ex.: regra removida após a pausa) o
	// bloco simplesmente não é renderizado.
	const matchedBreakpoint =
		isPending && request.method !== undefined && requestHeaders !== undefined
			? findMatchingRuleAction(rules, {
					url: request.url,
					method: request.method,
					headers: requestHeaders,
					body: request.request?.postData,
				})
			: undefined;
	const breakpointDescription =
		matchedBreakpoint?.type === 'breakpoint'
			? matchedBreakpoint.action.description?.trim() || undefined
			: undefined;

	return (
		<aside className="flex h-full min-h-0 min-w-0 w-full flex-col bg-background">
			<header
				className="flex shrink-0 flex-col gap-1 border-b bg-card px-2.5 py-1.5 text-xs"
				data-testid="request-inspector-header"
			>
				<div className="flex items-center gap-2">
					<strong className="font-mono">
						{request.method === undefined ? t('table.methodMissing') : request.method}
					</strong>
					<span
						className="min-w-0 flex-1 max-h-16 overflow-auto break-all font-mono select-all"
						title={request.url}
					>
						{request.url}
					</span>
					{dockControl}
					<Button
						variant="ghost"
						size="icon"
						onClick={onClose}
						aria-label={t('inspector.close')}
						title={t('inspector.close')}
						className="size-6 text-muted-foreground"
					>
						<LucideIcon name="x" />
					</Button>
				</div>
				<div
					className="flex flex-wrap items-center gap-x-3 gap-y-1"
					data-testid="request-inspector-status-row"
				>
					<RequestStatus request={request} />
					<span className="font-mono text-muted-foreground">
						{formatDuration(request.duration)}
					</span>
					{isPending ? (
						<span
							className="inline-flex items-center gap-1 text-warning"
							data-testid="awaiting-decision-badge"
						>
							<LucideIcon name="hourglass" className="size-3.5" />
							{t('inspector.awaitingDecision')}
						</span>
					) : request.captureError ? null : (
						<span
							className="inline-flex items-center gap-1 text-muted-foreground"
							data-testid="resolved-badge"
						>
							<LucideIcon name="check-circle" className="size-3.5" />
							{t('inspector.resolved')}
						</span>
					)}
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button
								size="sm"
								variant="outline"
								disabled={Boolean(request.captureError)}
								className="ml-auto h-6 gap-1 px-2 text-xs"
								data-testid="request-inspector-create-rule"
							>
								<LucideIcon name="plus" className="h-4 w-4" />
								{t('inspector.createRule')}
								<LucideIcon name="chevron-down" className="h-4 w-4" />
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							{(['mock', 'breakpoint', 'transform', 'requestDelay'] as const).map((type) => {
								const action: Action =
									type === 'mock'
										? { type: 'mock', enabled: true, status: 200, headers: {} }
										: type === 'breakpoint'
											? { type: 'breakpoint', enabled: true }
											: type === 'transform'
												? { type: 'transform', enabled: true, mode: 'declarative', operations: [] }
												: { type: 'requestDelay', enabled: true, timeMs: 1000 };
								const v = getActionVisuals(action);
								return (
									<DropdownMenuItem
										key={type}
										data-testid={`request-inspector-create-rule-${type}`}
										onSelect={() => onCreateRule(request, requestId, type)}
										className="gap-2"
									>
										<LucideIcon name={v.iconName} className="size-3.5 text-muted-foreground" />
										<span>{v.label}</span>
									</DropdownMenuItem>
								);
							})}
						</DropdownMenuContent>
					</DropdownMenu>
					{request.generatedRuleId && (
						<Button
							size="sm"
							variant="outline"
							onClick={() => onOpenInRulesLab(request.generatedRuleId!)}
							className="h-6 gap-1 px-2 text-xs"
						>
							<LucideIcon name="flask" className="h-4 w-4" />
							{t('inspector.openInRulesLab')}
						</Button>
					)}
				</div>
			</header>

			{request.captureError && (
				<div className="flex shrink-0 items-start gap-2 border-b border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
					<LucideIcon name="alert-triangle" className="mt-0.5 h-4 w-4 shrink-0" />
					<span className="break-all">
						{t('inspector.captureFailed', { error: request.captureError })}
					</span>
				</div>
			)}

			{!request.captureError && request.bodyUnavailableReason && (
				<div className="flex shrink-0 items-start gap-2 border-b bg-muted/40 p-2 text-xs text-muted-foreground">
					<LucideIcon name="info" className="mt-0.5 h-4 w-4 shrink-0" />
					<span className="break-all">{request.bodyUnavailableReason}</span>
				</div>
			)}

			{isPending && breakpointDescription && (
				<div
					className="flex shrink-0 items-start gap-2 border-b border-warning/50 bg-warning/10 p-2 text-xs text-warning"
					data-testid="breakpoint-description-banner"
				>
					<LucideIcon name="octagon-alert" className="mt-0.5 h-4 w-4 shrink-0" />
					<div className="min-w-0">
						<div className="font-medium">{t('inspector.breakpointPaused')}</div>
						<p className="mt-0.5 break-words text-foreground">{breakpointDescription}</p>
					</div>
				</div>
			)}

			<Tabs
				value={preferredTab === 'modifications' && !hasModifications ? 'overview' : preferredTab}
				onValueChange={setPreferredTab}
				className="flex min-h-32 flex-1 flex-col"
			>
				<TabsList className="h-8 shrink-0 justify-start gap-1 overflow-x-auto rounded-none border-b bg-card px-1 py-0 [&>button]:h-full [&>button]:rounded-none [&>button]:border-b-2 [&>button]:border-transparent [&>button]:px-2 [&>button]:text-xs [&>button[data-state=active]]:border-primary [&>button[data-state=active]]:bg-transparent [&>button[data-state=active]]:shadow-none">
					<TabsTrigger value="overview">{t('inspector.tabs.overview')}</TabsTrigger>
					<TabsTrigger value="request">{t('inspector.tabs.request')}</TabsTrigger>
					<TabsTrigger value="response">{t('inspector.tabs.response')}</TabsTrigger>
					{hasModifications && (
						<TabsTrigger value="modifications" data-testid="tab-modifications">
							{t('inspector.tabs.modifications')}
						</TabsTrigger>
					)}
				</TabsList>

				<div key={requestId} className="min-h-0 flex-1 overflow-auto px-3 pb-3">
					<TabsContent value="overview">
						<RequestOverview request={request} />
					</TabsContent>

					<TabsContent value="request" className="space-y-3">
						<div>
							<h3 className="mb-1 text-xs font-medium">{t('inspector.headers')}</h3>
							<HeaderTable
								headers={requestHeaders}
								emptyMessage={t('inspector.noRequestHeaders')}
							/>
						</div>
						<div>
							<BodyViewer
								body={request.request?.postData}
								label={t('inspector.body')}
								expandedHeight={false}
							/>
						</div>
					</TabsContent>

					<TabsContent value="response" className="space-y-3">
						<div>
							<h3 className="mb-1 text-xs font-medium">{t('inspector.headers')}</h3>
							<HeaderTable
								headers={responseHeaders}
								emptyMessage={t('inspector.noResponseHeaders')}
							/>
						</div>
						<div>
							<BodyViewer
								body={responseBody}
								mimeType={request.mimeType}
								bodyUnavailableReason={request.bodyUnavailableReason}
								label={t('inspector.body')}
								expandedHeight
							/>
						</div>

						{/* comparação inline com mock atual */}
						<MockComparison request={request} rules={rules} />
					</TabsContent>

					{hasModifications && (
						<TabsContent value="modifications" className="space-y-3">
							<ModificationsView request={request} />
						</TabsContent>
					)}
				</div>
			</Tabs>
		</aside>
	);
}

function RequestOverview({ request }: { request: InterceptedResponse }) {
	const { t } = useTranslation('commandCenter');
	const timing = request.networkTiming;
	const transfer = request.captureError ? undefined : getTransferSizeTooltip(request);
	const measurements = [
		[t('inspector.dns'), timing?.dnsMs],
		[t('inspector.tcp'), timing?.tcpMs],
		[t('inspector.tls'), timing?.tlsMs],
		[t('inspector.ttfb'), timing?.ttfbMs],
	] as const;
	const measured = measurements.filter(
		(entry): entry is readonly [string, number] => entry[1] !== undefined,
	);
	const peak = Math.max(0, ...measured.map(([, ms]) => ms));
	const details = [
		[t('table.columns.timestamp'), formatRequestTime(request.timestamp)],
		[t('filterFields.status'), request.statusText],
		[t('inspector.resourceType'), request.type],
		[
			t('inspector.mime'),
			request.mimeType === undefined ? t('table.noContentType') : request.mimeType,
		],
		[
			t('inspector.transferred'),
			timing?.transferSize === undefined ? transfer : formatBytes(timing.transferSize),
		],
		[
			t('inspector.applied'),
			request.appliedTypes?.length
				? getAppliedTypes(request)
						.map((type) => APPLIED_TYPE_LABELS[type])
						.join(', ')
				: undefined,
		],
	];
	return (
		<div className="@container">
			<div className="grid gap-4 text-xs @[760px]:grid-cols-2">
				<div>
					<h3 className="py-1.5 font-semibold">{t('inspector.summary')}</h3>
					<dl>
						{details.map(
							([label, value]) =>
								value !== undefined &&
								value !== '' && (
									<div
										className="grid grid-cols-[32%_1fr] gap-2 border-b border-border/60 py-1.5"
										key={label}
									>
										<dt className="text-muted-foreground">{label}</dt>
										<dd className="min-w-0 [overflow-wrap:anywhere] font-mono">{value}</dd>
									</div>
								),
						)}
					</dl>
					{typeof request.mockLatencyMs === 'number' && (
						<div className="mt-2 border-l-2 border-primary bg-accent/40 px-2 py-1.5">
							{t('inspector.mockLatency', { ms: request.mockLatencyMs })}
						</div>
					)}
				</div>
				{measured.length > 0 && (
					<div>
						<h3 className="py-1.5 font-semibold">{t('inspector.timing')}</h3>
						<dl aria-label={t('inspector.timingComparison')}>
							{measured.map(([label, ms]) => (
								<div
									className="grid grid-cols-[3rem_1fr] items-center gap-3 border-b border-border/60 py-1.5"
									key={label}
								>
									<dt className="text-muted-foreground">{label}</dt>
									<dd className="flex items-center gap-2 font-mono">
										<span aria-hidden="true" className="h-1.5 flex-1 bg-muted">
											{peak > 0 && (
												<span
													className="block h-full bg-primary/70"
													style={{ width: `${(ms / peak) * 100}%` }}
												/>
											)}
										</span>
										<span className="w-24 text-right">{formatDuration(ms)}</span>
									</dd>
								</div>
							))}
						</dl>
					</div>
				)}
			</div>
		</div>
	);
}

function HeaderTable({
	headers,
	emptyMessage,
}: {
	headers: Record<string, string> | undefined;
	emptyMessage: string;
}) {
	const entries = headers === undefined ? [] : Object.entries(headers);
	if (entries.length === 0) {
		return <div className="text-sm text-muted-foreground">{emptyMessage}</div>;
	}
	return (
		<div className="rounded-md border">
			{entries.map(([k, v]) => (
				<div
					key={k}
					className="grid gap-2 border-b px-2 py-1 last:border-b-0"
					style={{ gridTemplateColumns: 'minmax(0, 34%) minmax(0, 1fr)' }}
				>
					<div className="font-mono text-xs font-semibold text-muted-foreground break-all">{k}</div>
					<div className="font-mono text-xs break-all">{v}</div>
				</div>
			))}
		</div>
	);
}

function mockMimeType(headers: Record<string, string> | undefined): string | undefined {
	if (!headers) return undefined;
	const key = Object.keys(headers).find((k) => k.toLowerCase() === 'content-type');
	if (!key) return undefined;
	return headers[key]?.split(';')[0]?.trim();
}

function MockComparison({ request, rules }: { request: InterceptedResponse; rules: Rule[] }) {
	const { t } = useTranslation('commandCenter');
	const view = buildReplayView(request, rules);
	if (!view.currentMock) return null;
	return (
		<div className="rounded-sm border border-primary/40 bg-accent/40 p-2 text-xs space-y-2">
			<div className="flex items-center gap-2">
				<LucideIcon name="flask" className="h-4 w-4" />
				<span className="font-medium">
					{t('inspector.mockActive', { rule: view.currentMock.ruleName })}
				</span>
			</div>
			<div>
				<span className="font-medium">{t('inspector.mockStatus')} </span>
				{view.currentMock.status} {view.currentMock.statusPhrase}
			</div>
			{view.currentMock.body !== undefined && (
				<BodyViewer
					body={view.currentMock.body}
					mimeType={mockMimeType(view.currentMock.headers)}
					label={t('inspector.mockBody')}
				/>
			)}
			<p className="text-muted-foreground">{t('inspector.mockComparisonHint')}</p>
		</div>
	);
}
