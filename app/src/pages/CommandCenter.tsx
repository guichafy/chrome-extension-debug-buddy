import { PanelBottom, PanelRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from 'react-i18next';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { InterceptedResponse } from '@/types/intercepted';
import type { ActionType, Rule } from '@/types/rules';
import { useAppOutlet } from '@/types/outletContext';
import { useRules } from '@/hooks/useRules';
import { RequestTimeline } from '@/components/command-center/RequestTimeline';
import { RequestInspector } from '@/components/command-center/RequestInspector';
import RuleEditor from '@/components/rules/RuleEditor';
import { PendingInterceptionDialog } from '@/components/command-center/PendingInterceptionDialog';
import { buildRuleDraftFromRequest } from '@/domain/quickMock';
import { cn } from '@/lib/utils';
import { filtersEqualUrl, parseFiltersFromUrl, serializeFiltersToUrl } from '@/lib/filterUrl';
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alert-dialog';

const VALID_RULE_TYPES: ReadonlySet<ActionType> = new Set<ActionType>([
	'mock',
	'breakpoint',
	'transform',
	'requestDelay',
]);

const isActionType = (value: string | null): value is ActionType =>
	value !== null && VALID_RULE_TYPES.has(value as ActionType);

const CommandCenter: React.FC = () => {
	const { t } = useTranslation(['commandCenter', 'common']);
	const navigate = useNavigate();
	const [searchParams, setSearchParams] = useSearchParams();

	const {
		isDebugging,
		filteredRequests,
		filters,
		setFilters,
		clearAllRequests,
		pendingInterceptions,
		approveInterception,
		approveInterceptionWithEdit,
		cancelInterception,
		rules,
		selectedId,
		selected,
		select,
		clear,
	} = useAppOutlet();

	const { addRule } = useRules();

	const [dockBelow, setDockBelow] = useState(false);
	const dockLabel = t(dockBelow ? 'inspector.dockRight' : 'inspector.dockBelow');
	const [clearDialogOpen, setClearDialogOpen] = useState(false);
	const [recentRuleId, setRecentRuleId] = useState<string | null>(null);
	const [createRuleError, setCreateRuleError] = useState<string | null>(null);

	const hydratedFromUrlRef = useRef(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: hidrata uma única vez
	useEffect(() => {
		if (hydratedFromUrlRef.current) return;
		hydratedFromUrlRef.current = true;
		const fromUrl = parseFiltersFromUrl(searchParams);
		if (fromUrl.length > 0) setFilters(fromUrl);
	}, []);

	useEffect(() => {
		if (!hydratedFromUrlRef.current) return;
		const desired = serializeFiltersToUrl(filters);
		const current = searchParams.getAll('filter');
		if (filtersEqualUrl(desired, current)) return;
		const next = new URLSearchParams(searchParams);
		next.delete('filter');
		for (const value of desired) next.append('filter', value);
		setSearchParams(next, { replace: true });
	}, [filters, searchParams, setSearchParams]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: selectedId é o gatilho da limpeza
	useEffect(() => {
		setRecentRuleId(null);
	}, [selectedId]);

	useEffect(() => {
		if (selectedId && !selected) clear();
	}, [selectedId, selected, clear]);

	const editParam = searchParams.get('edit');
	const createRuleParam = searchParams.get('createRule');
	const createRuleTypeParam = searchParams.get('type');

	const editSheetTargetId = editParam;
	const createRuleTargetId = !editParam && createRuleParam ? createRuleParam : null;
	const createRuleType = isActionType(createRuleTypeParam) ? createRuleTypeParam : null;

	// editTarget aponta para a entry da fila unificada de pendentes (Phase 5).
	// createRuleTarget continua puxando de `filteredRequests` (snapshot do
	// IndexedDB) — basta que `persistRequest` no background tenha rodado antes
	// do enqueue, o que é garantido em ambos os caminhos (request-stage chain e
	// response-stage legacy breakpoint).
	const editTarget = editSheetTargetId ? (pendingInterceptions[editSheetTargetId] ?? null) : null;
	const createRuleTarget = createRuleTargetId
		? (filteredRequests[createRuleTargetId] ?? null)
		: null;

	useEffect(() => {
		const next = new URLSearchParams(searchParams);
		let changed = false;
		if (editParam && !editTarget) {
			next.delete('edit');
			changed = true;
		}
		if (createRuleParam && (!createRuleTarget || !createRuleType) && !editParam) {
			next.delete('createRule');
			next.delete('type');
			changed = true;
		}
		if (editParam && editTarget && (createRuleParam || createRuleTypeParam)) {
			next.delete('createRule');
			next.delete('type');
			changed = true;
		}
		if (changed) setSearchParams(next, { replace: true });
	}, [
		editParam,
		createRuleParam,
		createRuleTypeParam,
		editTarget,
		createRuleTarget,
		createRuleType,
		searchParams,
		setSearchParams,
	]);

	const closeEditSheet = useCallback(() => {
		const next = new URLSearchParams(searchParams);
		next.delete('edit');
		setSearchParams(next, { replace: true });
	}, [searchParams, setSearchParams]);

	const closeCreateRule = useCallback(() => {
		const next = new URLSearchParams(searchParams);
		next.delete('createRule');
		next.delete('type');
		setSearchParams(next, { replace: true });
		setCreateRuleError(null);
	}, [searchParams, setSearchParams]);

	const openCreateRuleFor = useCallback(
		(requestId: string, actionType: ActionType) => {
			const next = new URLSearchParams(searchParams);
			next.set('createRule', requestId);
			next.set('type', actionType);
			next.delete('edit');
			setSearchParams(next, { replace: true });
			setCreateRuleError(null);
		},
		[searchParams, setSearchParams],
	);

	const handleClearHistory = async () => {
		await clearAllRequests();
		setClearDialogOpen(false);
		clear();
	};

	const handleCreateRule = (
		_request: InterceptedResponse,
		requestId: string,
		actionType: ActionType,
	) => {
		openCreateRuleFor(requestId, actionType);
	};

	const draftResult = useMemo(() => {
		if (!createRuleTarget || !createRuleType) return null;
		return buildRuleDraftFromRequest(createRuleTarget, {
			type: createRuleType,
			includeQueryString: false,
			headerMatchers: [],
		});
	}, [createRuleTarget, createRuleType]);

	const handleCreateRuleSave = async (
		newRule: Omit<Rule, 'id' | 'createdAt' | 'updatedAt'>,
	): Promise<boolean> => {
		const created = await addRule(
			newRule.name,
			newRule.matchers,
			newRule.actions[0],
			newRule.stage,
		);
		if (created) {
			setRecentRuleId(created.id);
			closeCreateRule();
			return true;
		}
		setCreateRuleError(t('page.createRuleSaveFailed'));
		return false;
	};

	const headerMatcherSource = useMemo(
		() =>
			createRuleTarget
				? {
						requestHeaders: createRuleTarget.request?.headers,
						responseHeaders: createRuleTarget.response?.headers ?? createRuleTarget.headers,
					}
				: undefined,
		[createRuleTarget],
	);

	const samplePayload = useMemo(() => {
		if (!createRuleTarget) return undefined;
		if (createRuleTarget.response && 'body' in createRuleTarget.response) {
			return createRuleTarget.response.body;
		}
		return createRuleTarget.body;
	}, [createRuleTarget]);

	return (
		<div className="@container/center h-full min-w-0">
			<div
				className={cn(
					'flex h-full min-h-0 flex-col overflow-hidden',
					!dockBelow && '@[940px]/center:flex-row',
				)}
			>
				<section
					className={cn(
						'min-h-0 min-w-0 overflow-hidden',
						selected ? 'basis-[43%] shrink-0' : 'flex-1',
						selected && !dockBelow && '@[940px]/center:basis-[55%]',
					)}
				>
					<RequestTimeline
						requests={filteredRequests}
						isDebugging={isDebugging}
						selectedId={selectedId}
						onSelect={select}
						filters={filters}
						onFiltersChange={setFilters}
						onClearHistory={() => setClearDialogOpen(true)}
					/>
				</section>

				{selected && selectedId && (
					<section
						className={cn(
							'min-h-0 min-w-0 flex-1 overflow-auto border-t',
							!dockBelow && '@[940px]/center:border-l @[940px]/center:border-t-0',
						)}
					>
						<RequestInspector
							dockControl={
								<Button
									variant="ghost"
									size="icon"
									className="hidden size-6 text-muted-foreground @[940px]/center:inline-flex"
									onClick={() => setDockBelow((current) => !current)}
									aria-label={dockLabel}
									title={dockLabel}
								>
									{dockBelow ? <PanelRight /> : <PanelBottom />}
								</Button>
							}
							request={{
								...selected,
								generatedRuleId: recentRuleId ?? selected.generatedRuleId,
							}}
							requestId={selectedId}
							onCreateRule={handleCreateRule}
							onOpenInRulesLab={(ruleId) => navigate(`/rules-lab?rule=${ruleId}`)}
							onClose={clear}
							rules={rules}
						/>
					</section>
				)}
			</div>

			{createRuleTarget && createRuleTargetId && createRuleType && draftResult?.ok && (
				<RuleEditor
					open
					mode="create"
					initialDraft={draftResult.draft}
					headerMatcherSource={headerMatcherSource}
					samplePayload={samplePayload}
					onOpenChange={(open) => {
						if (!open) closeCreateRule();
					}}
					onSave={handleCreateRuleSave}
				/>
			)}

			{createRuleTarget && draftResult && !draftResult.ok && (
				<AlertDialog open onOpenChange={(o) => !o && closeCreateRule()}>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{t('page.createRuleFailedTitle')}</AlertDialogTitle>
							<AlertDialogDescription>{draftResult.error.message}</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogAction onClick={closeCreateRule}>
								{t('common:actions.close')}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			)}

			{createRuleError && (
				<AlertDialog open onOpenChange={() => setCreateRuleError(null)}>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{t('page.saveErrorTitle')}</AlertDialogTitle>
							<AlertDialogDescription>{createRuleError}</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogAction onClick={() => setCreateRuleError(null)}>
								{t('page.ok')}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			)}

			{editTarget && editSheetTargetId && (
				<PendingInterceptionDialog
					open
					onOpenChange={(open) => {
						if (!open) closeEditSheet();
					}}
					entry={editTarget}
					onApprove={approveInterception}
					onApproveWithEdit={approveInterceptionWithEdit}
					onCancel={cancelInterception}
				/>
			)}

			<AlertDialog open={clearDialogOpen} onOpenChange={setClearDialogOpen}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{t('page.clearHistoryTitle')}</AlertDialogTitle>
						<AlertDialogDescription>{t('page.clearHistoryDescription')}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
						<AlertDialogAction
							onClick={handleClearHistory}
							className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
						>
							{t('page.clearHistoryConfirm')}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
};

export default CommandCenter;
