import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { countRegexes } from '@/lib/session/privacy/config';
import type { RedactionConfig } from '@/lib/session/types';
import { Trans, useTranslation } from 'react-i18next';

interface Props {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onConfirm: () => void;
	/** Redação em vigor durante a gravação; ausente em sessões antigas. */
	captureRedaction: RedactionConfig[] | undefined;
}

export function ExportConfirmDialog({ open, onOpenChange, onConfirm, captureRedaction }: Props) {
	const { t } = useTranslation(['sessions', 'common']);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{t('exportDialog.title')}</DialogTitle>
					<DialogDescription className="text-sm">
						<Trans
							t={t}
							i18nKey="exportDialog.description"
							components={{ strong: <strong />, code: <code /> }}
						/>
					</DialogDescription>
				</DialogHeader>

				<section className="rounded border bg-muted/30 p-3 text-xs">
					<p className="mb-2 font-medium">{t('exportDialog.maskingHeading')}</p>
					{captureRedaction === undefined ? (
						<p className="text-amber-600 dark:text-amber-400">{t('exportDialog.maskingUnknown')}</p>
					) : (
						captureRedaction.map((config, index) => (
							<div key={index} className="mb-2">
								{captureRedaction.length > 1 && (
									<p className="mb-1 font-medium">
										{index === 0
											? t('exportDialog.periodStart')
											: t('exportDialog.periodChange', { index })}
									</p>
								)}
								<RedactionSummary config={config} />
							</div>
						))
					)}
					<p className="mt-2 text-muted-foreground">
						<Trans t={t} i18nKey="exportDialog.editHint" components={{ strong: <strong /> }} />
					</p>
				</section>

				<DialogFooter>
					<Button variant="ghost" onClick={() => onOpenChange(false)}>
						{t('common:actions.cancel')}
					</Button>
					<Button
						variant="destructive"
						onClick={() => {
							onConfirm();
							onOpenChange(false);
						}}
					>
						{t('exportDialog.confirm')}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function RedactionSummary({ config }: { config: RedactionConfig }) {
	const { t } = useTranslation('sessions');
	if (!config.enabled) {
		return (
			<p className="text-amber-600 dark:text-amber-400">
				<Trans t={t} i18nKey="exportDialog.maskingDisabled" components={{ strong: <strong /> }} />
			</p>
		);
	}
	return (
		<ul className="list-disc space-y-0.5 pl-5">
			<li>
				<Trans
					t={t}
					i18nKey="exportDialog.headers"
					values={{
						keys: config.headerKeys.length,
						regex: countRegexes(config.headerRegex),
					}}
					components={{ strong: <strong /> }}
				/>
			</li>
			<li>
				<Trans
					t={t}
					i18nKey="exportDialog.body"
					values={{ total: countRegexes(config.bodyRegex) }}
					components={{ strong: <strong /> }}
				/>
			</li>
			<li>
				<Trans
					t={t}
					i18nKey="exportDialog.console"
					values={{
						state: config.consoleEnabled
							? t('exportDialog.consoleRedacting', {
									total: countRegexes(config.consoleRegex),
								})
							: t('exportDialog.consoleDisabled'),
					}}
					components={{ strong: <strong /> }}
				/>
			</li>
			<li>
				<Trans
					t={t}
					i18nKey="exportDialog.rrweb"
					values={{
						state: config.rrwebMaskAllInputs
							? t('exportDialog.rrwebAllInputs')
							: t('exportDialog.rrwebSensitiveOnly'),
					}}
					components={{ strong: <strong /> }}
				/>
			</li>
			<li>
				<Trans
					t={t}
					i18nKey="exportDialog.truncatePaths"
					values={{
						state: config.truncateUserPaths ? t('exportDialog.yes') : t('exportDialog.no'),
					}}
					components={{ strong: <strong /> }}
				/>
			</li>
		</ul>
	);
}
