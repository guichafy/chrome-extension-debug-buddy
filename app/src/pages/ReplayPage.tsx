import { Trans, useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { RecommendationsTab } from '@/components/replay/RecommendationsTab';
import { EventRow } from '@/components/replay/EventRow';
import { PhaseList } from '@/components/replay/PhaseList';
import { ReplayRequestsTab } from '@/components/replay/ReplayRequestsTab';
import { RrwebPlayer } from '@/components/replay/RrwebPlayer';
import { Checkbox } from '@/components/ui/checkbox';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useReplayPlayhead } from '@/hooks/useReplayPlayhead';
import { replayCutoff } from '@/lib/session/replayCutoff';
import { sessionStore } from '@/lib/session/storage';
import type { RrwebEvent, Session, SessionEvent } from '@/lib/session/types';

const FILTERS: SessionEvent['type'][] = ['network', 'console', 'route', 'error', 'detection'];

function originOfUrl(rawUrl: string): string {
	try {
		return new URL(rawUrl).origin;
	} catch {
		return rawUrl;
	}
}

export function ReplayPage() {
	const { t } = useTranslation('replay');
	const { sessionId } = useParams<{ sessionId: string }>();
	const [session, setSession] = useState<Session | null>(null);
	const [currentOrigin, setCurrentOrigin] = useState<string>('');
	const [enabled, setEnabled] = useState<Record<string, boolean>>({
		network: true,
		console: true,
		route: true,
		error: true,
		detection: false,
	});
	const playhead = useReplayPlayhead();

	useEffect(() => {
		if (!sessionId) return;
		// Limpa estado anterior pra mostrar "Carregando…" e não vazar dados de outra sessão
		// se o usuário trocar de URL durante o load.
		setSession(null);
		let cancelled = false;
		void sessionStore.get(sessionId).then((s) => {
			if (!cancelled) setSession(s);
		});
		return () => {
			cancelled = true;
		};
	}, [sessionId]);

	useEffect(() => {
		// Lê origem da tab ativa pra comparar com a sessão importada (banner de aviso).
		// Sem fallback: se não houver chrome.tabs (testes/iframe), o banner simplesmente não aparece.
		if (!chrome?.tabs?.query) return;
		let cancelled = false;
		const result = chrome.tabs.query({ active: true, currentWindow: true });
		// Em testes, o mock pode retornar undefined — nesse caso o efeito vira no-op.
		if (!result || typeof (result as Promise<unknown>).then !== 'function') return;
		void (result as Promise<chrome.tabs.Tab[]>).then((tabs) => {
			if (cancelled) return;
			const url = tabs[0]?.url;
			if (url) setCurrentOrigin(originOfUrl(url));
		});
		return () => {
			cancelled = true;
		};
	}, []);

	if (!session) {
		return <div className="p-4 text-muted-foreground text-sm">{t('page.loading')}</div>;
	}

	// Narrowing explícito para evitar que o branch do RrwebPlayer dependa de `?? []`
	// (no-fallbacks: o player só monta com array real e ≥ 2 eventos).
	const rrwebEvents: RrwebEvent[] | undefined = session.rrwebEvents;
	const hasRrweb = !!rrwebEvents && rrwebEvents.length >= 2;
	const cutoffTimestamp = replayCutoff(rrwebEvents, playhead.currentMs);
	const visibleEvents = session.events.filter(
		(e) => enabled[e.type] && e.timestamp <= cutoffTimestamp,
	);
	const importedOrigin = originOfUrl(session.metadata.initialUrl);
	const showOriginBanner =
		session.origin === 'imported' &&
		!!currentOrigin &&
		!!importedOrigin &&
		importedOrigin !== currentOrigin;

	return (
		<div className="flex h-full min-h-[670px] flex-col gap-2 p-2">
			<div className="flex flex-wrap items-center justify-between gap-1 px-1">
				<h1 className="truncate font-semibold text-sm" title={session.metadata.initialUrl}>
					{t('page.title', { url: session.metadata.initialUrl })}
				</h1>
				<span className="text-muted-foreground text-xs">
					{t('page.stats', {
						events: session.events.length,
						phases: session.detectionPhases.length,
						visual: session.rrwebEvents?.length ?? 0,
					})}
				</span>
			</div>

			{showOriginBanner && (
				<div
					role="alert"
					className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-warning text-xs"
				>
					<Trans
						t={t}
						i18nKey="page.originBanner"
						values={{ importedOrigin, currentOrigin }}
						components={{ strong: <strong /> }}
					/>
				</div>
			)}

			<div className="flex flex-1 flex-col gap-1.5 overflow-hidden">
				{/* Player wrapper sizes naturalmente ao conteúdo do RrwebPlayer
				    (iframe de replay + controller bar). Sem aspect-ratio forçado nem
				    overflow-hidden — o player decide suas dimensões internamente
				    (ResizeObserver) e o wrapper acompanha. flex-shrink-0 impede que
				    o flex column comprima o player quando a aba abaixo tem muito
				    conteúdo. bg-black mantido como fallback durante load do iframe.
				    O fallback (sem rrweb) usa min-h-[200px] para ter área visível. */}
				<div className="flex-shrink-0 rounded border bg-black">
					{hasRrweb && rrwebEvents ? (
						<RrwebPlayer
							ref={playhead.playerRef}
							events={rrwebEvents}
							onTimeUpdate={playhead.onTimeUpdate}
						/>
					) : (
						<div className="flex min-h-[200px] items-center justify-center p-6 text-center text-muted-foreground text-sm">
							{t('page.noVisual')}
							<br />
							{t('page.noVisualHint')}
						</div>
					)}
				</div>

				{/* Embaixo: tabs full-width preenchendo o espaço restante. */}
				<div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden">
					<Tabs defaultValue="timeline" className="flex h-full flex-col gap-1.5 overflow-hidden">
						<TabsList className="h-8 max-w-full shrink-0 justify-start self-start overflow-x-auto bg-card [&>button]:px-2 [&>button]:py-1 [&>button]:text-xs">
							<TabsTrigger value="timeline">{t('page.tabs.timeline')}</TabsTrigger>
							<TabsTrigger value="requests">
								{t('page.tabs.requests')}
								{(() => {
									const count = session.events.filter(
										(e) => e.type === 'network' && e.timestamp <= cutoffTimestamp,
									).length;
									if (count === 0) return null;
									return <span className="ml-2 rounded bg-muted px-1.5 text-[10px]">{count}</span>;
								})()}
							</TabsTrigger>
							<TabsTrigger value="recommendations">
								{t('page.tabs.recommendations')}
								{(session.recommendations?.length ?? 0) > 0 && (
									<span className="ml-2 rounded bg-muted px-1.5 text-[10px]">
										{session.recommendations?.length}
									</span>
								)}
							</TabsTrigger>
						</TabsList>

						<TabsContent
							value="timeline"
							className="mt-0 grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)_auto] gap-1.5 overflow-hidden lg:grid-cols-[1fr_16rem] lg:grid-rows-[auto_minmax(0,1fr)]"
						>
							<div className="flex flex-wrap items-center gap-2 bg-card px-2 py-1 text-xs lg:col-span-2">
								<span className="font-medium">{t('page.filters')}</span>
								{FILTERS.map((f) => (
									<label key={f} htmlFor={`filter-${f}`} className="flex items-center gap-1">
										<Checkbox
											id={`filter-${f}`}
											checked={!!enabled[f]}
											onCheckedChange={(v) => setEnabled((prev) => ({ ...prev, [f]: v === true }))}
										/>
										{f}
									</label>
								))}
							</div>

							<div className="flex-1 overflow-auto rounded border">
								{visibleEvents.length === 0 ? (
									<p className="p-3 text-muted-foreground text-sm">
										{t('page.noEvents', { seconds: (playhead.currentMs / 1000).toFixed(2) })}
									</p>
								) : (
									visibleEvents.map((ev, i) => (
										<EventRow key={i} event={ev} startedAt={session.startedAt} />
									))
								)}
							</div>

							<aside className="max-h-20 overflow-auto lg:max-h-none">
								<PhaseList phases={session.detectionPhases} />
							</aside>
						</TabsContent>

						<TabsContent value="requests" className="mt-0 flex-1 overflow-hidden">
							<ReplayRequestsTab events={session.events} cutoffTimestamp={cutoffTimestamp} />
						</TabsContent>

						<TabsContent value="recommendations" className="mt-0 flex-1 overflow-hidden">
							<RecommendationsTab items={session.recommendations ?? []} />
						</TabsContent>
					</Tabs>
				</div>
			</div>
		</div>
	);
}
