import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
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
import { ScrollArea } from '@/components/ui/scroll-area';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LucideIcon } from '@/components/ui/lucide-icon';
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { createTemplateRule } from '@/domain/ruleTemplates';
import type { RuleTemplateId } from '@/domain/ruleTemplates';
import { filterActionsForStage } from '@/domain/actionDefaults';
import { DEFAULT_STAGE_BY_TYPE } from '@/domain/quickMock';
import type { Action, Matcher, Rule, RuleDraft, RuleStage } from '@/types/rules';
import { isActionValidForStage } from '@/types/rules';
import {
	getActionSummary,
	getActionVisuals,
	getMatcherSummary,
} from '@/components/rules-lab/ruleVisuals';
import { ActionChainEditor } from './ActionChainEditor';
import { HeaderMatcherSelector, type HeaderMatcherSource } from './HeaderMatcherSelector';
import { PresetWelcome } from './PresetWelcome';
import { UnifiedMatcherEditor } from './UnifiedMatcherEditor';

interface RuleEditorProps {
	open: boolean;
	mode: 'create' | 'edit';
	rule?: Rule;
	onOpenChange: (open: boolean) => void;
	onSave: (rule: Omit<Rule, 'id' | 'createdAt' | 'updatedAt'>) => Promise<boolean>;
	skipTypeStep?: boolean;
	initialDraft?: RuleDraft;
	headerMatcherSource?: HeaderMatcherSource;
	/**
	 * Body capturado da response que originou esta regra (quando criada via
	 * Quick Mock / Request Inspector). Repassado ao ActionEditor para popular
	 * o preview do TransformActionEditor com a resposta real em vez do exemplo
	 * fixo.
	 */
	samplePayload?: string;
	/** Aviso sobre o rascunho inicial, visível em todos os passos. */
	notice?: string;
}

type EditorView = 'welcome' | 'editor';

type WizardStep = 'type' | 'matcher' | 'action' | 'review';

const FULL_STEPS: readonly WizardStep[] = ['type', 'matcher', 'action', 'review'] as const;
const STEPS_WITHOUT_TYPE: readonly WizardStep[] = ['matcher', 'action', 'review'] as const;

// Rótulo/descrição de cada passo: ruleEditor:steps.<step>.label|description.

// Phase 1 (compat): o wizard atual lida só com os 4 tipos clássicos; os novos
// `requestModify`/`responseModify`/`block` ficam para Phase 4 (UI dual-stage).
// `delay` foi renomeado para `requestDelay` no schema.
type LegacyEditableType = 'mock' | 'transform' | 'requestDelay' | 'breakpoint';

// Descrição de cada tipo no card: ruleEditor:typeDescriptions.<tipo>.

const ACTION_TYPE_ORDER: ReadonlyArray<LegacyEditableType> = [
	'breakpoint',
	'mock',
	'transform',
	'requestDelay',
];

const createDefaultActionForType = (type: LegacyEditableType): Action => {
	switch (type) {
		case 'mock':
			return { type: 'mock', enabled: true, status: 200, headers: {} };
		case 'requestDelay':
			return { type: 'requestDelay', enabled: true, timeMs: 1000 };
		case 'transform':
			return { type: 'transform', enabled: true, mode: 'declarative', operations: [] };
		case 'breakpoint':
			return { type: 'breakpoint', enabled: true, description: '' };
		default: {
			const exhaustive: never = type;
			throw new Error(`Tipo de ação não suportado: ${String(exhaustive)}`);
		}
	}
};

const DEFAULT_MATCHERS: Matcher[] = [
	{ type: 'url', enabled: true, pattern: '', isRegex: false },
	{ type: 'method', enabled: true, method: 'ANY' },
];

const DEFAULT_ACTION: Action = {
	type: 'mock',
	enabled: true,
	status: 200,
	headers: {},
};

interface DraftSnapshot {
	name: string;
	enabled: boolean;
	stage: RuleStage;
	matchers: Matcher[];
	actions: Action[];
}

const snapshot = (s: DraftSnapshot): string => JSON.stringify(s);

// Defaults stage-aware para o seed inicial das ações quando o usuário troca o
// stage e perde todas as actions válidas. Em Request stage, default é
// requestDelay (não-terminal, mais didático que mock); em Response, mock.
function defaultFirstActionForStage(stage: RuleStage): Action {
	if (stage === 'request') {
		return { type: 'requestDelay', enabled: true, timeMs: 1000 };
	}
	return { type: 'mock', enabled: true, status: 200, headers: {} };
}

interface FieldError {
	id: string;
	message: string;
	step: WizardStep;
}

const RuleEditor: React.FC<RuleEditorProps> = ({
	open,
	mode,
	rule,
	onOpenChange,
	onSave,
	skipTypeStep = false,
	initialDraft,
	headerMatcherSource,
	samplePayload,
	notice,
}) => {
	const { t } = useTranslation(['ruleEditor', 'rules', 'common']);
	const STEPS = skipTypeStep ? STEPS_WITHOUT_TYPE : FULL_STEPS;
	const [view, setView] = useState<EditorView>(mode === 'edit' ? 'editor' : 'welcome');
	const [cameFromWelcome, setCameFromWelcome] = useState(false);
	const [name, setName] = useState(rule?.name || t('defaultName'));
	const [matchers, setMatchers] = useState<Matcher[]>(rule?.matchers ?? DEFAULT_MATCHERS);
	// Phase 4: editor opera sobre `actions: Action[]` (chain). O Tipo step
	// continua usando o tipo da PRIMEIRA action como indicador visual, mas o
	// chain editor no step Ação pode adicionar/reordenar/remover actions.
	const [actions, setActions] = useState<Action[]>(rule?.actions ?? [DEFAULT_ACTION]);
	const [stage, setStage] = useState<RuleStage>(rule?.stage ?? DEFAULT_STAGE_BY_TYPE.mock);
	// Estágio escolhido no seletor: a troca de tipo só volta ao padrão do tipo
	// enquanto a pessoa não tiver escolhido um estágio explicitamente.
	const [stageChosen, setStageChosen] = useState(false);
	const [enabled, setEnabled] = useState(rule?.enabled !== false);
	const [step, setStep] = useState<WizardStep>(skipTypeStep ? 'matcher' : 'type');
	const [maxStepIndexReached, setMaxStepIndexReached] = useState(0);
	const [initialSnapshot, setInitialSnapshot] = useState<string>('');
	const [showCancelConfirm, setShowCancelConfirm] = useState(false);
	const [isSaving, setIsSaving] = useState(false);
	const initSessionRef = useRef(false);

	// `action` (singular) é a primeira posição da chain, usada por type cards,
	// summary e diff. Ausente quando todas foram removidas: a validação exige
	// ao menos uma antes de salvar.
	const action: Action | undefined = actions[0];
	const setAction = (next: Action) => {
		setActions((prev) => {
			if (prev.length === 0) return [next];
			const copy = [...prev];
			copy[0] = next;
			return copy;
		});
	};

	const currentDraftKey = useMemo(
		() => snapshot({ name, enabled, stage, matchers, actions }),
		[name, enabled, stage, matchers, actions],
	);
	const hasUnsavedChanges = useMemo(() => {
		if (view !== 'editor') return false;
		if (initialSnapshot.length === 0) return false;
		return currentDraftKey !== initialSnapshot;
	}, [view, initialSnapshot, currentDraftKey]);

	const restoreBodyPointerEvents = () => {
		document.body.style.pointerEvents = '';
	};

	const closeDialog = () => {
		onOpenChange(false);
		restoreBodyPointerEvents();
		requestAnimationFrame(restoreBodyPointerEvents);
		setTimeout(restoreBodyPointerEvents, 50);
		setTimeout(restoreBodyPointerEvents, 200);
		setTimeout(restoreBodyPointerEvents, 500);
	};

	const handleOpenChange = (newOpen: boolean) => {
		if (!newOpen) {
			if (hasUnsavedChanges) {
				setShowCancelConfirm(true);
				return;
			}
			closeDialog();
			return;
		}
		onOpenChange(newOpen);
	};

	useEffect(() => {
		const reset = () => {
			document.body.style.pointerEvents = '';
		};
		if (!open) {
			reset();
			const t1 = setTimeout(reset, 50);
			const t2 = setTimeout(reset, 200);
			const t3 = setTimeout(reset, 500);
			return () => {
				clearTimeout(t1);
				clearTimeout(t2);
				clearTimeout(t3);
			};
		}
		return reset;
	}, [open]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: STEPS é derivado de skipTypeStep
	useEffect(() => {
		if (!open) {
			initSessionRef.current = false;
			return;
		}
		if (initSessionRef.current) return;
		initSessionRef.current = true;
		setStageChosen(false);

		if (mode === 'edit' && rule) {
			setName(rule.name);
			setMatchers(rule.matchers);
			setActions(rule.actions);
			setStage(rule.stage);
			setEnabled(rule.enabled);
			setView('editor');
			setCameFromWelcome(false);
			setStep(skipTypeStep ? 'matcher' : 'type');
			setMaxStepIndexReached(STEPS.length - 1);
			setInitialSnapshot(
				snapshot({
					name: rule.name,
					enabled: rule.enabled,
					stage: rule.stage,
					matchers: rule.matchers,
					actions: rule.actions,
				}),
			);
			setShowCancelConfirm(false);
			return;
		}
		if (mode === 'create') {
			if (initialDraft) {
				setName(initialDraft.name);
				setMatchers(initialDraft.matchers);
				setActions(initialDraft.actions);
				setStage(initialDraft.stage);
				setEnabled(initialDraft.enabled);
				setView('editor');
				setCameFromWelcome(false);
				setStep(skipTypeStep ? 'matcher' : 'type');
				setMaxStepIndexReached(0);
				setInitialSnapshot(
					snapshot({
						name: initialDraft.name,
						enabled: initialDraft.enabled,
						stage: initialDraft.stage,
						matchers: initialDraft.matchers,
						actions: initialDraft.actions,
					}),
				);
				setShowCancelConfirm(false);
				return;
			}
			setName(t('defaultName'));
			setMatchers(DEFAULT_MATCHERS);
			setActions([DEFAULT_ACTION]);
			setStage(DEFAULT_STAGE_BY_TYPE.mock);
			setEnabled(true);
			setView(skipTypeStep ? 'editor' : 'welcome');
			setCameFromWelcome(false);
			setStep(skipTypeStep ? 'matcher' : 'type');
			setMaxStepIndexReached(0);
			setInitialSnapshot('');
			setShowCancelConfirm(false);
		}
	}, [open, mode, rule, skipTypeStep, initialDraft]);

	const beginEditingFromDraft = (draft: DraftSnapshot) => {
		setName(draft.name);
		setMatchers(draft.matchers);
		setActions(draft.actions);
		setStage(draft.stage);
		setStageChosen(false);
		setEnabled(draft.enabled);
		setStep('type');
		setMaxStepIndexReached(0);
		setCameFromWelcome(true);
		setInitialSnapshot(snapshot(draft));
		setView('editor');
	};

	const applyTemplateDraft = (templateId: RuleTemplateId) => {
		const draft = createTemplateRule(templateId);
		const matchersForEditing = draft.matchers.map((m) =>
			m.type === 'url' ? { ...m, enabled: true } : m,
		);
		beginEditingFromDraft({
			name: draft.name,
			enabled: draft.enabled,
			stage: draft.stage,
			matchers: matchersForEditing,
			actions: draft.actions,
		});
	};

	const startBlank = () => {
		beginEditingFromDraft({
			name: t('defaultName'),
			enabled: true,
			stage: DEFAULT_STAGE_BY_TYPE.mock,
			matchers: DEFAULT_MATCHERS,
			actions: [DEFAULT_ACTION],
		});
	};

	const goBackToWelcome = () => {
		setView('welcome');
		setStep('type');
		setMaxStepIndexReached(0);
		setInitialSnapshot('');
	};

	const validationErrors = useMemo<FieldError[]>(() => {
		const errors: FieldError[] = [];
		if (!name.trim()) {
			errors.push({
				id: 'name-empty',
				message: t('validation.nameEmpty'),
				step: skipTypeStep ? 'matcher' : 'type',
			});
		}
		const enabledUrlMatcher = matchers.find((m) => m.type === 'url' && m.enabled);
		if (!enabledUrlMatcher) {
			errors.push({
				id: 'url-matcher-missing',
				message: t('validation.urlMatcherMissing'),
				step: 'matcher',
			});
		} else if (enabledUrlMatcher.type === 'url' && enabledUrlMatcher.pattern.trim().length === 0) {
			errors.push({
				id: 'url-pattern-empty',
				message: t('validation.urlPatternEmpty'),
				step: 'matcher',
			});
		}
		const enabledMethodMatcher = matchers.find((m) => m.type === 'method' && m.enabled);
		if (enabledMethodMatcher && enabledMethodMatcher.type === 'method') {
			const methods = Array.isArray(enabledMethodMatcher.method)
				? enabledMethodMatcher.method
				: enabledMethodMatcher.method
					? [enabledMethodMatcher.method]
					: [];
			if (methods.length === 0) {
				errors.push({
					id: 'method-empty',
					message: t('validation.methodEmpty'),
					step: 'matcher',
				});
			}
		}
		if (actions.length === 0) {
			errors.push({
				id: 'action-missing',
				message: t('validation.actionMissing'),
				step: 'action',
			});
		}
		return errors;
	}, [name, matchers, actions, skipTypeStep, t]);

	const hasErrors = validationErrors.length > 0;

	const handleSave = async () => {
		if (hasErrors) {
			setStep(validationErrors[0].step);
			return;
		}

		setIsSaving(true);
		try {
			const success = await onSave({
				name: name.trim(),
				enabled,
				stage,
				matchers,
				actions,
			});
			if (success) {
				setInitialSnapshot(snapshot({ name, enabled, stage, matchers, actions }));
				closeDialog();
			}
		} finally {
			setIsSaving(false);
		}
	};

	const stepIndex = STEPS.indexOf(step);
	const isFirstStep = stepIndex === 0;
	const isLastStep = stepIndex === STEPS.length - 1;

	const goToStep = (target: WizardStep) => {
		const targetIndex = STEPS.indexOf(target);
		if (mode === 'edit' || targetIndex <= maxStepIndexReached) {
			setStep(target);
			setMaxStepIndexReached((prev) => Math.max(prev, targetIndex));
		}
	};

	const goNext = () => {
		if (isLastStep) return;
		const next = STEPS[stepIndex + 1];
		setStep(next);
		setMaxStepIndexReached((prev) => Math.max(prev, stepIndex + 1));
	};

	const goPrevious = () => {
		if (isFirstStep) return;
		const prev = STEPS[stepIndex - 1];
		setStep(prev);
	};

	const isWelcome = view === 'welcome';
	const showBackToWelcome =
		view === 'editor' && cameFromWelcome && mode === 'create' && step === 'type';

	const visuals = getActionVisuals(action);

	// Type step: substitui (apenas) a primeira action pelo template do tipo
	// selecionado. Demais actions da chain permanecem (filtradas pelo stage).
	// O stage acompanha o padrão do tipo (mock → Request, para não chamar o
	// servidor). Um stage escolhido no seletor é mantido enquanto o tipo for
	// válido nele — ex.: requestDelay só roda em Request stage.
	const handleSelectType = (target: LegacyEditableType) => {
		if (mode === 'edit') return;
		if (action?.type === target) return;
		const newAction = createDefaultActionForType(target);
		const keepsStage = stageChosen && isActionValidForStage(newAction.type, stage);
		const newStage = keepsStage ? stage : DEFAULT_STAGE_BY_TYPE[target];
		if (newStage !== stage) {
			const surviving = filterActionsForStage(actions, newStage);
			const others = surviving.length > 0 ? surviving.slice(1) : [];
			setStage(newStage);
			setActions([newAction, ...others]);
			return;
		}
		setAction(newAction);
	};

	// Troca o stage filtrando actions inválidas e re-seedando se ficar vazio.
	// Em edit mode o seletor é bloqueado — não chega aqui via UI.
	const handleStageChange = (next: RuleStage) => {
		if (next === stage) return;
		const surviving = filterActionsForStage(actions, next);
		const seeded = surviving.length > 0 ? surviving : [defaultFirstActionForStage(next)];
		setStage(next);
		setStageChosen(true);
		setActions(seeded);
	};

	const renderTypeStep = () => {
		const isLocked = mode === 'edit';
		return (
			<div className="space-y-4">
				<div>
					<Label htmlFor="ruleName">{t('typeStep.nameLabel')}</Label>
					<Input
						id="ruleName"
						value={name}
						onChange={(e) => setName(e.target.value)}
						placeholder={t('typeStep.namePlaceholder')}
						className="w-full"
					/>
				</div>

				<fieldset className="space-y-2" data-testid="rule-wizard-stage">
					<legend className="text-sm font-medium">{t('typeStep.stageLegend')}</legend>
					<p className="text-xs text-muted-foreground">
						<Trans t={t} i18nKey="typeStep.stageHelp" components={{ strong: <strong /> }} />
					</p>
					<Select
						value={stage}
						onValueChange={(value) => handleStageChange(value as RuleStage)}
						disabled={isLocked}
					>
						<SelectTrigger
							id="rule-wizard-stage-trigger"
							className="w-full max-w-xs"
							data-testid="rule-wizard-stage-trigger"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="request" data-testid="rule-wizard-stage-option-request">
								{t('typeStep.stageRequestOption')}
							</SelectItem>
							<SelectItem value="response" data-testid="rule-wizard-stage-option-response">
								{t('typeStep.stageResponseOption')}
							</SelectItem>
						</SelectContent>
					</Select>
					{isLocked && (
						<p className="text-xs text-muted-foreground" data-testid="rule-wizard-stage-locked">
							{t('typeStep.stageLocked')}
						</p>
					)}
				</fieldset>

				<fieldset className="space-y-2" data-testid="rule-wizard-type-cards">
					<legend className="text-sm font-medium">{t('typeStep.typeLegend')}</legend>
					<p className="text-xs text-muted-foreground">
						{isLocked ? t('typeStep.typeLocked') : t('typeStep.typeHelp')}
					</p>
					<div className="grid gap-3 sm:grid-cols-2">
						{ACTION_TYPE_ORDER.map((type) => {
							const v = getActionVisuals(createDefaultActionForType(type));
							const isSelected = action?.type === type;
							const disabled = isLocked && !isSelected;
							return (
								<button
									key={type}
									type="button"
									aria-pressed={isSelected}
									aria-disabled={disabled}
									disabled={disabled}
									onClick={() => handleSelectType(type)}
									className={cn(
										'group flex items-start gap-3 rounded-lg border p-4 text-left transition-colors',
										isSelected
											? cn(
													'ring-2 ring-offset-2 ring-offset-background',
													v.borderClass,
													'border-2',
													'bg-card',
												)
											: 'border-muted-foreground/20 bg-card hover:bg-muted/40',
										disabled && 'cursor-not-allowed opacity-50 hover:bg-card',
										!disabled && !isSelected && 'cursor-pointer',
									)}
									data-testid={`rule-wizard-type-card-${type}`}
									data-selected={isSelected ? 'true' : 'false'}
								>
									<div
										className={cn(
											'flex h-10 w-10 shrink-0 items-center justify-center rounded-md',
											v.bgClass,
											v.textClass,
										)}
									>
										<LucideIcon name={v.iconName} className="h-5 w-5" />
									</div>
									<div className="flex-1">
										<div className="flex items-center gap-2 text-sm font-medium">
											{v.label}
											{isSelected && (
												<span
													className={cn(
														'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide',
														v.bgClass,
														v.textClass,
													)}
													data-testid={`rule-wizard-type-card-${type}-selected-badge`}
												>
													<LucideIcon name="check" className="h-3 w-3" />
													{t('typeStep.selected')}
												</span>
											)}
										</div>
										<p className="mt-1 text-sm text-muted-foreground">
											{type === 'mock' && isSelected && stage === 'response'
												? t('typeDescriptions.mockAfterResponse')
												: t(`typeDescriptions.${type}`)}
										</p>
									</div>
								</button>
							);
						})}
					</div>
				</fieldset>

				<div className="flex items-center space-x-2">
					<Checkbox
						id="rule-enabled"
						checked={enabled}
						onCheckedChange={(checked) => setEnabled(checked === true)}
					/>
					<Label htmlFor="rule-enabled">{t('typeStep.enabled')}</Label>
				</div>
			</div>
		);
	};

	const renderNameField = () => (
		<div>
			<Label htmlFor="ruleName">{t('typeStep.nameLabel')}</Label>
			<Input
				id="ruleName"
				value={name}
				onChange={(e) => setName(e.target.value)}
				placeholder={t('typeStep.namePlaceholder')}
				className="w-full"
			/>
		</div>
	);

	const renderMatcherStep = () => (
		<div className="space-y-3">
			{skipTypeStep && renderNameField()}
			<div>
				<h3 className="mb-1 text-lg font-medium">{t('matcherStep.title')}</h3>
				<p className="mb-4 text-sm text-muted-foreground">{t('matcherStep.description')}</p>
			</div>
			<UnifiedMatcherEditor matchers={matchers} onChange={setMatchers} stage={stage} />
			{headerMatcherSource && (
				<HeaderMatcherSelector
					headers={headerMatcherSource}
					matchers={matchers}
					stage={stage}
					onChange={setMatchers}
				/>
			)}
		</div>
	);

	const renderActionStep = () => (
		<div className="rounded-lg bg-muted p-4">
			<div className="mb-3 flex items-center gap-2 rounded-md border bg-background px-3 py-2">
				<span
					className={cn(
						'flex h-7 w-7 shrink-0 items-center justify-center rounded-md',
						visuals.bgClass,
						visuals.textClass,
					)}
				>
					<LucideIcon name={visuals.iconName} className="h-4 w-4" />
				</span>
				<div className="text-sm">
					<span className="text-muted-foreground">
						{t('actionStep.chain', { total: actions.length })}
					</span>
					<strong>{t('actionStep.stage', { stage: t(`rules:stages.${stage}`) })}</strong>
				</div>
			</div>
			<h3 className="mb-2 text-lg font-medium">{t('actionStep.title')}</h3>
			<p className="mb-4 text-sm text-muted-foreground">{t('actionStep.description')}</p>
			<ActionChainEditor
				actions={actions}
				stage={stage}
				onChange={setActions}
				samplePayload={samplePayload}
			/>
		</div>
	);

	const renderReviewStep = () => {
		const matcherSummary = getMatcherSummary(matchers);
		const actionSummary = getActionSummary(action);
		return (
			<div className="space-y-3">
				<div className="rounded-lg border bg-card p-4">
					<div className="mb-3 flex items-center gap-3">
						<div
							className={cn(
								'flex h-9 w-9 shrink-0 items-center justify-center rounded-md',
								visuals.bgClass,
								visuals.textClass,
							)}
						>
							<LucideIcon name={visuals.iconName} className="h-4 w-4" />
						</div>
						<div className="flex-1">
							<div className="text-sm font-medium">{name || t('review.unnamed')}</div>
							<div className="text-xs text-muted-foreground">
								{enabled ? t('review.activeOnSave') : t('review.pausedOnSave')}
							</div>
						</div>
					</div>
					<dl className="grid gap-2 text-sm">
						<div className="grid grid-cols-[110px_1fr] gap-2">
							<dt className="text-muted-foreground">{t('review.type')}</dt>
							<dd>{visuals.label}</dd>
						</div>
						<div className="grid grid-cols-[110px_1fr] gap-2">
							<dt className="text-muted-foreground">{t('review.matcher')}</dt>
							<dd className="break-all">{matcherSummary}</dd>
						</div>
						<div className="grid grid-cols-[110px_1fr] gap-2">
							<dt className="text-muted-foreground">{t('review.action')}</dt>
							<dd className="break-all">{actionSummary}</dd>
						</div>
					</dl>
				</div>

				{renderDiffSection()}

				{hasErrors ? (
					<div
						className="rounded-lg border border-destructive/40 bg-destructive/10 p-4"
						data-testid="rule-wizard-errors"
					>
						<div className="mb-2 flex items-center gap-2 text-sm font-medium text-destructive">
							<LucideIcon name="alert-triangle" className="h-4 w-4" />
							{t('review.fixErrors')}
						</div>
						<ul className="space-y-1 text-sm">
							{validationErrors.map((err) => (
								<li key={err.id}>
									<button
										type="button"
										onClick={() => goToStep(err.step)}
										className="inline-flex items-start gap-2 text-left text-destructive hover:underline"
										data-testid={`rule-wizard-error-${err.id}`}
									>
										<LucideIcon name="x-circle" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
										<span>
											{err.message}
											<span className="ml-1 text-xs text-muted-foreground">
												{t('review.errorStep', { step: t(`steps.${err.step}.label`) })}
											</span>
										</span>
									</button>
								</li>
							))}
						</ul>
					</div>
				) : (
					<div
						className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-200"
						data-testid="rule-wizard-ready"
					>
						<div className="flex items-center gap-2 font-medium">
							<LucideIcon name="check-circle" className="h-4 w-4" />
							{t('review.ready')}
						</div>
						<p className="mt-1 text-xs text-emerald-200/80">{t('review.readyHint')}</p>
					</div>
				)}
			</div>
		);
	};

	const renderDiffSection = () => {
		if (mode !== 'edit' || !rule) return null;

		const beforeMatcherSummary = getMatcherSummary(rule.matchers);
		const afterMatcherSummary = getMatcherSummary(matchers);
		const beforeActionSummary = getActionSummary(rule.actions[0]);
		const afterActionSummary = getActionSummary(action);

		const matchersChanged = JSON.stringify(rule.matchers) !== JSON.stringify(matchers);
		const actionChanged = JSON.stringify(rule.actions[0]) !== JSON.stringify(action);
		const nameChanged = rule.name !== name;
		const enabledChanged = rule.enabled !== enabled;

		const anyChange = nameChanged || enabledChanged || matchersChanged || actionChanged;

		if (!anyChange) {
			return (
				<div
					className="rounded-lg border border-muted-foreground/20 bg-muted/40 p-3 text-xs text-muted-foreground"
					data-testid="rule-wizard-diff-empty"
				>
					{t('diff.noChanges')}
				</div>
			);
		}

		const rows: Array<{
			id: string;
			label: string;
			before: string;
			after: string;
			changed: boolean;
		}> = [
			{
				id: 'name',
				label: t('diff.name'),
				before: rule.name,
				after: name,
				changed: nameChanged,
			},
			{
				id: 'enabled',
				label: t('diff.state'),
				before: rule.enabled ? t('diff.active') : t('diff.paused'),
				after: enabled ? t('diff.active') : t('diff.paused'),
				changed: enabledChanged,
			},
			{
				id: 'matcher',
				label: t('diff.matcher'),
				before: beforeMatcherSummary,
				after: afterMatcherSummary,
				changed: matchersChanged,
			},
			{
				id: 'action',
				label: t('diff.action'),
				before: beforeActionSummary,
				after: afterActionSummary,
				changed: actionChanged,
			},
		];

		return (
			<div className="rounded-lg border bg-card p-4" data-testid="rule-wizard-diff">
				<div className="mb-2 flex items-center gap-2 text-sm font-medium">
					<LucideIcon name="rotate-ccw" className="h-4 w-4 text-muted-foreground" />
					{t('diff.title')}
				</div>
				<dl className="space-y-2 text-sm">
					{rows.map((row) => (
						<div
							key={row.id}
							className={cn(
								'grid grid-cols-[110px_1fr] items-start gap-2 rounded px-2 py-1',
								row.changed && 'bg-amber-500/10 ring-1 ring-amber-500/30',
							)}
							data-testid={`rule-wizard-diff-row-${row.id}`}
							data-changed={row.changed ? 'true' : 'false'}
						>
							<dt
								className={cn(
									'text-xs font-medium uppercase tracking-wide',
									row.changed ? 'text-amber-300' : 'text-muted-foreground',
								)}
							>
								{row.label}
							</dt>
							<dd className="break-all">
								{row.changed ? (
									<span className="flex flex-wrap items-center gap-1.5">
										<span className="rounded bg-rose-500/10 px-1.5 py-0.5 text-rose-300 line-through">
											{row.before || '—'}
										</span>
										<LucideIcon
											name="arrow-right"
											className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
										/>
										<span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300">
											{row.after || '—'}
										</span>
									</span>
								) : (
									<span className="text-muted-foreground">{row.after || '—'}</span>
								)}
							</dd>
						</div>
					))}
				</dl>
			</div>
		);
	};

	const renderStepContent = () => {
		switch (step) {
			case 'type':
				return renderTypeStep();
			case 'matcher':
				return renderMatcherStep();
			case 'action':
				return renderActionStep();
			case 'review':
				return renderReviewStep();
		}
	};

	const stepIsClickable = (target: WizardStep): boolean => {
		if (mode === 'edit') return true;
		const targetIndex = STEPS.indexOf(target);
		return targetIndex <= maxStepIndexReached;
	};

	return (
		<>
			<Dialog open={open} onOpenChange={handleOpenChange}>
				<DialogContent
					className="flex max-h-[95vh] w-[95vw] max-w-[1400px] flex-col overflow-hidden sm:max-w-[1400px]"
					onCloseAutoFocus={(e) => {
						e.preventDefault();
						restoreBodyPointerEvents();
					}}
				>
					<DialogHeader>
						{showBackToWelcome && (
							<button
								type="button"
								onClick={goBackToWelcome}
								className="mb-1 inline-flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
							>
								<LucideIcon name="arrow-left" className="h-3 w-3" />
								{t('dialog.back')}
							</button>
						)}
						<DialogTitle>
							{mode === 'edit'
								? t('dialog.editTitle')
								: isWelcome
									? t('dialog.newTitle')
									: t('dialog.configureTitle')}
						</DialogTitle>
						<DialogDescription>
							{mode === 'edit'
								? t('dialog.editDescription')
								: isWelcome
									? t('dialog.welcomeDescription')
									: t(`steps.${step}.description`)}
						</DialogDescription>
					</DialogHeader>

					{isWelcome ? (
						<PresetWelcome onSelectBlank={startBlank} onSelectPreset={applyTemplateDraft} />
					) : (
						<>
							{notice && (
								<div
									className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm"
									role="status"
									data-testid="rule-wizard-notice"
								>
									<LucideIcon
										name="alert-triangle"
										className="mt-0.5 h-4 w-4 shrink-0 text-warning"
									/>
									{notice}
								</div>
							)}
							<nav
								aria-label={t('steps.navAriaLabel')}
								className="flex items-center justify-between gap-2 border-y py-3"
								data-testid="rule-wizard-steps"
							>
								{STEPS.map((s, idx) => {
									const isCurrent = s === step;
									const isReached = idx <= maxStepIndexReached || mode === 'edit';
									const clickable = stepIsClickable(s);
									return (
										<React.Fragment key={s}>
											<button
												type="button"
												onClick={() => clickable && goToStep(s)}
												disabled={!clickable}
												className={cn(
													'flex flex-1 items-center gap-2 rounded-md px-2 py-1 text-left text-sm transition-colors',
													clickable
														? 'hover:bg-muted/60 cursor-pointer'
														: 'cursor-not-allowed opacity-60',
													isCurrent && 'bg-primary/10 text-primary',
												)}
												data-testid={`rule-wizard-step-${s}`}
												aria-current={isCurrent ? 'step' : undefined}
											>
												<span
													className={cn(
														'flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium',
														isCurrent
															? 'border-primary bg-primary text-primary-foreground'
															: isReached
																? 'border-primary/60 text-primary'
																: 'border-muted-foreground/30 text-muted-foreground',
													)}
												>
													{idx + 1}
												</span>
												<span className="hidden truncate font-medium sm:inline">
													{t(`steps.${s}.label`)}
												</span>
											</button>
											{idx < STEPS.length - 1 && (
												<LucideIcon
													name="chevron-right"
													className="h-4 w-4 shrink-0 text-muted-foreground"
												/>
											)}
										</React.Fragment>
									);
								})}
							</nav>

							<ScrollArea className="flex-1 overflow-y-auto pr-2">
								<div className="py-2">{renderStepContent()}</div>
							</ScrollArea>

							<DialogFooter className="mt-2 flex !flex-row items-center !justify-between gap-2 border-t pt-3">
								<Button
									type="button"
									variant="ghost"
									onClick={() => {
										if (hasUnsavedChanges) {
											setShowCancelConfirm(true);
										} else {
											closeDialog();
										}
									}}
									disabled={isSaving}
								>
									{t('common:actions.cancel')}
								</Button>
								<div className="flex items-center gap-2">
									<Button
										type="button"
										variant="outline"
										onClick={goPrevious}
										disabled={isFirstStep || isSaving}
									>
										<LucideIcon name="arrow-left" className="mr-1 h-4 w-4" />
										{t('dialog.previous')}
									</Button>
									{isLastStep ? (
										<Button
											type="button"
											onClick={handleSave}
											disabled={isSaving || hasErrors}
											className="primary-button flex items-center gap-2"
											data-testid="rule-wizard-save"
										>
											{isSaving ? (
												<LucideIcon name="refresh" className="h-4 w-4 animate-spin" />
											) : (
												<LucideIcon
													name={mode === 'create' ? 'plus' : 'save'}
													className="h-4 w-4"
												/>
											)}
											{mode === 'create' ? t('dialog.add') : t('common:actions.save')}
										</Button>
									) : (
										<Button type="button" onClick={goNext} disabled={isSaving}>
											{t('dialog.next')}
											<LucideIcon name="arrow-right" className="ml-1 h-4 w-4" />
										</Button>
									)}
								</div>
							</DialogFooter>
						</>
					)}
				</DialogContent>
			</Dialog>

			<AlertDialog
				open={showCancelConfirm}
				onOpenChange={(o) => {
					if (!o) setShowCancelConfirm(false);
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{t('discard.title')}</AlertDialogTitle>
						<AlertDialogDescription>{t('discard.description')}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel onClick={() => setShowCancelConfirm(false)}>
							{t('discard.keepEditing')}
						</AlertDialogCancel>
						<AlertDialogAction
							onClick={() => {
								setShowCancelConfirm(false);
								closeDialog();
							}}
						>
							{t('discard.confirm')}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
};

export default RuleEditor;
