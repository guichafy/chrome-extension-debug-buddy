import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { SelectTabDialog } from '../components/select-tab/SelectTabDialog';
import { AppSidebar } from '../components/layout/AppSidebar';
import { NetworkMetricsBar } from '../components/layout/NetworkMetricsBar';
import { SiteHeader } from '../components/layout/SiteHeader';
import { ActionErrorBanner } from '../components/layout/ActionErrorBanner';
import { SidebarProvider, SidebarInset } from '@/components/ui/sidebar';
import { Skeleton } from '@/components/ui/skeleton';
import { useDebugging } from '../hooks/useDebugging';
import { useAllRequests } from '../hooks/useAllRequests';
import { usePendingInterceptions } from '../hooks/usePendingInterceptions';
import { useRules } from '../hooks/useRules';
import { useRequestSelection } from '../hooks/useRequestSelection';
import { useSessionMarker } from '../hooks/useSessionMarker';
import { useNetworkMetrics } from '../hooks/useNetworkMetrics';
import { PendingActionDock } from '@/components/command-center/PendingActionDock';
import { usePendingHotkeys } from '@/components/command-center/usePendingHotkeys';
import type { SetTargetTabErrorCode } from '@/types/messages';
import type { AppOutletContext } from '@/types/outletContext';

const RouteFallback: React.FC = () => (
	<div className="flex flex-col gap-3 p-6">
		<Skeleton className="h-8 w-48" />
		<Skeleton className="h-4 w-full max-w-md" />
		<div className="mt-4 grid gap-2">
			<Skeleton className="h-10 w-full" />
			<Skeleton className="h-10 w-full" />
			<Skeleton className="h-10 w-full" />
		</div>
	</div>
);

const Layout: React.FC = () => {
	const { t } = useTranslation(['layout', 'common']);
	const { isDebugging, targetTab, startDebugging, stopDebugging } = useDebugging();

	// Estado consolidado: o Layout passa a ser dono dos hooks que antes eram
	// instanciados duplicadamente por CommandCenter. As rotas filhas consomem
	// o estado via useOutletContext (ver useAppOutlet em types/outletContext.ts).
	const allRequestsState = useAllRequests();
	const { historyError, dismissHistoryError } = allRequestsState;
	const pendingState = usePendingInterceptions();
	const rulesState = useRules();
	const selectionState = useRequestSelection(allRequestsState.filteredRequests);

	const sessionMarker = useSessionMarker();
	const metrics = useNetworkMetrics(allRequestsState.allRequests, sessionMarker);

	// Live Insights está disponível em qualquer modo (com ou sem gravação)
	// enquanto há tab alvo selecionada. O painel é aberto via Sheet pelo
	// botão no SiteHeader; quando a interceptação está OFF o painel mostra
	// um banner pedindo pra iniciar (cache fica vazio sem broadcasts).
	// Quando a gravação está ativa, o replay tem sua própria
	// RecommendationsTab — os dois canais coexistem.
	const [selectTabDialogOpen, setSelectTabDialogOpen] = useState(false);

	useEffect(() => {
		const messageListener = (message: any) => {
			if (message.action === 'openSelectTabDialog') {
				setSelectTabDialogOpen(true);
			}
		};
		chrome.runtime.onMessage.addListener(messageListener);
		return () => {
			chrome.runtime.onMessage.removeListener(messageListener);
		};
	}, []);

	const [actionError, setActionError] = useState<string | null>(null);

	const handleSelectTab = async (tabId: number, tabTitle: string, tabUrl: string) => {
		setActionError(null);
		let failure: { errorCode?: SetTargetTabErrorCode; error?: string };
		try {
			const response = await chrome.runtime.sendMessage({
				action: 'setTargetTab',
				tabId,
				tabTitle,
				tabUrl,
			});
			if (response?.success) return;
			failure = response ?? { error: t('common:errors.noResponse') };
		} catch (error) {
			failure = { error: error instanceof Error ? error.message : String(error) };
		}
		setActionError(
			failure.errorCode === 'analysis_active'
				? t('actionError.analysisActive')
				: t('actionError.selectTab', { error: failure.error }),
		);
	};

	// Memoizar o objeto context para evitar re-render em cascata em todas as
	// rotas filhas a cada render do Layout. Os campos individuais já são
	// estáveis (useState/useCallback nos hooks); só agregamos.
	const outletContext = useMemo<AppOutletContext>(
		() => ({
			isDebugging,
			selectedId: selectionState.selectedId,
			selected: selectionState.selected,
			select: selectionState.select,
			clear: selectionState.clear,
			allRequests: allRequestsState.allRequests,
			filteredRequests: allRequestsState.filteredRequests,
			filters: allRequestsState.filters,
			setFilters: allRequestsState.setFilters,
			clearAllRequests: allRequestsState.clearAllRequests,
			pendingInterceptions: pendingState.pendingInterceptions,
			approveInterception: pendingState.approveInterception,
			approveInterceptionWithEdit: pendingState.approveInterceptionWithEdit,
			cancelInterception: pendingState.cancelInterception,
			ignoreAllPending: pendingState.ignoreAllPending,
			rules: rulesState.rules,
		}),
		[
			isDebugging,
			selectionState.selectedId,
			selectionState.selected,
			selectionState.select,
			selectionState.clear,
			allRequestsState.allRequests,
			allRequestsState.filteredRequests,
			allRequestsState.filters,
			allRequestsState.setFilters,
			allRequestsState.clearAllRequests,
			pendingState.pendingInterceptions,
			pendingState.approveInterception,
			pendingState.approveInterceptionWithEdit,
			pendingState.cancelInterception,
			pendingState.ignoreAllPending,
			rulesState.rules,
		],
	);

	const navigate = useNavigate();
	const location = useLocation();

	// Derivação do alvo do Dock — mesma fórmula que vivia em CommandCenter:
	// "selectedId se for pendente, senão primeiro pendente". Promovida para o
	// Layout porque o Dock agora é global. PendingInterception não tem campo
	// `timestamp` — usamos a ordem de inserção do Record (Object.keys preserva
	// insertion order em modern V8) que reflete a chegada das interceptações.
	//
	// `hasSelectedPending` traduz literalmente "a request selecionada está na
	// fila de pendentes". Tem que ser derivado de `manualIdx >= 0`, e não de
	// `targetIndex !== null`: o último também é true quando há pendentes mas a
	// seleção é uma request comum (manualIdx === -1, targetIndex cai pro 0).
	// Confundir os dois leva o Dock a navegar pra `?edit=<id-da-selecionada>`
	// (não-pendente), e o CommandCenter remove o param automaticamente porque
	// não encontra a entry em `pendingInterceptions`.
	const { pendingIdsOrdered, pendingCount, dockTargetIndex, hasSelectedPending, nextPendingUrl } =
		useMemo(() => {
			const ids = Object.keys(pendingState.pendingInterceptions);
			const manualIdx = selectionState.selectedId ? ids.indexOf(selectionState.selectedId) : -1;
			const targetIndex = manualIdx >= 0 ? manualIdx : ids.length > 0 ? 0 : null;
			const targetId = targetIndex !== null ? ids[targetIndex] : undefined;
			const url = targetId ? (pendingState.pendingInterceptions[targetId]?.url ?? null) : null;
			return {
				pendingIdsOrdered: ids,
				pendingCount: ids.length,
				dockTargetIndex: targetIndex,
				hasSelectedPending: manualIdx >= 0,
				nextPendingUrl: url,
			};
		}, [pendingState.pendingInterceptions, selectionState.selectedId]);

	const dockTargetId = hasSelectedPending
		? (selectionState.selectedId ?? pendingIdsOrdered[0])
		: pendingIdsOrdered[0];

	const { goneError, dismissGoneError } = pendingState;
	const bannerMessage = actionError ?? goneError;
	const dismissActionError = useCallback(() => {
		setActionError(null);
		dismissGoneError();
	}, [dismissGoneError]);

	// No modelo dual-stage não há ação "ignorar" separada — aprovar sem
	// modificações libera o request via Fetch.continueRequest no Request stage
	// ou continueRequest pass-through no Response stage. As duas hotkeys
	// históricas (A/I) caem no mesmo `approveInterception` por consistência.
	const approveNext = useCallback(async () => {
		if (!dockTargetId) return;
		setActionError(null);
		const result = await pendingState.approveInterception(dockTargetId);
		if (!result.success) {
			setActionError(t('actionError.releasePending', { error: result.error }));
		}
	}, [dockTargetId, pendingState.approveInterception, t]);

	// Editar / Criar Mock: navegam para /command-center com query param. Quando
	// já estamos lá, react-router só atualiza search params (sem unmount).
	// CommandCenter hidrata o param e abre o sheet/panel correspondente
	// (hidratação é feita na Task 6 deste refactor).
	const editNext = useCallback(() => {
		if (!dockTargetId) return;
		navigate(`/command-center?edit=${encodeURIComponent(dockTargetId)}`);
	}, [dockTargetId, navigate]);

	const createMockNext = useCallback(() => {
		if (!dockTargetId) return;
		navigate(`/command-center?createRule=${encodeURIComponent(dockTargetId)}&type=mock`);
	}, [dockTargetId, navigate]);

	const handleIgnoreAll = useCallback(async () => {
		const { succeeded, failed } = await pendingState.ignoreAllPending();
		if (failed.length === 0) return;
		const detail = failed.map((f) => `- ${f.requestId}: ${f.error}`).join('\n');
		setActionError(t('dock.ignoreAllResult', { succeeded, failed: failed.length, detail }));
	}, [pendingState.ignoreAllPending, t]);

	const navigateNext = useCallback(() => {
		if (pendingIdsOrdered.length === 0) return;
		const idx = dockTargetIndex ?? -1;
		const nextIndex = (idx + 1 + pendingIdsOrdered.length) % pendingIdsOrdered.length;
		const target = pendingIdsOrdered[nextIndex];
		if (target) selectionState.select(target);
	}, [pendingIdsOrdered, selectionState.select, dockTargetIndex]);

	const navigatePrev = useCallback(() => {
		if (pendingIdsOrdered.length === 0) return;
		const idx = dockTargetIndex ?? 0;
		const nextIndex = (idx - 1 + pendingIdsOrdered.length) % pendingIdsOrdered.length;
		const target = pendingIdsOrdered[nextIndex];
		if (target) selectionState.select(target);
	}, [pendingIdsOrdered, selectionState.select, dockTargetIndex]);

	const onViewPending = useCallback(() => {
		const alreadyPending = allRequestsState.filters.some(
			(f) => f.field === 'state' && f.value === 'pending',
		);
		if (!alreadyPending) {
			allRequestsState.setFilters([
				...allRequestsState.filters,
				{ id: crypto.randomUUID(), field: 'state', operator: 'is', value: 'pending' },
			]);
		}
		if (location.pathname !== '/command-center') {
			navigate('/command-center');
		}
	}, [allRequestsState.filters, allRequestsState.setFilters, location.pathname, navigate]);

	usePendingHotkeys({
		enabled: pendingCount > 0,
		// J/K só fazem sentido quando há ao menos 2 pausadas — caso contrário
		// `navigateNext`/`navigatePrev` seriam no-ops e ainda assim consumiriam
		// o keystroke do usuário (que pode estar usando J/K para scroll).
		navEnabled: pendingCount > 1,
		onApprove: approveNext,
		onIgnore: approveNext,
		onNext: navigateNext,
		onPrev: navigatePrev,
		onEscape: selectionState.clear,
	});

	return (
		<SidebarProvider
			className="h-dvh min-h-0"
			style={{ '--sidebar-width': '11.75rem' } as React.CSSProperties}
		>
			<AppSidebar />
			<SidebarInset className="min-w-0 overflow-hidden">
				<SelectTabDialog
					open={selectTabDialogOpen}
					onOpenChange={setSelectTabDialogOpen}
					onSelectTab={handleSelectTab}
				/>
				<SiteHeader
					targetTab={targetTab}
					isDebugging={isDebugging}
					onSelectTabClick={() => setSelectTabDialogOpen(true)}
					onStartDebugging={() => startDebugging()}
					onStopDebugging={() => stopDebugging()}
				/>
				{bannerMessage && (
					<ActionErrorBanner message={bannerMessage} onDismiss={dismissActionError} />
				)}
				{historyError && (
					<ActionErrorBanner
						message={t(`actionError.${historyError.operation}`, {
							error: historyError.error ?? t('common:errors.noResponse'),
						})}
						onDismiss={dismissHistoryError}
					/>
				)}
				<div className="main-content-container flex-1 min-h-0 min-w-0 overflow-auto">
					<Suspense fallback={<RouteFallback />}>
						<Outlet context={outletContext} />
					</Suspense>
				</div>
				<PendingActionDock
					pendingCount={pendingCount}
					currentIndex={dockTargetIndex}
					hasSelectedPending={hasSelectedPending}
					nextPendingUrl={nextPendingUrl}
					onApproveNext={approveNext}
					onEditNext={editNext}
					onCreateMockNext={createMockNext}
					onIgnoreAll={handleIgnoreAll}
					onViewPending={onViewPending}
				/>
				<footer className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t bg-card px-2 py-1 text-xs text-muted-foreground whitespace-nowrap">
					<span className="inline-flex items-center gap-2 font-medium">
						<span
							className={
								isDebugging
									? 'size-2 rounded-full bg-success'
									: 'size-2 rounded-full border border-muted-foreground'
							}
						/>
						{t(isDebugging ? 'metrics.active' : 'metrics.inactive')}
					</span>
					<NetworkMetricsBar session={metrics.session} />
				</footer>
			</SidebarInset>
		</SidebarProvider>
	);
};

export default Layout;
