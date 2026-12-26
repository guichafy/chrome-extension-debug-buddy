import { i18n } from '@/i18n/instance';
import { useState, useEffect, useCallback } from 'react';
import type { Action, Matcher, Rule, RuleDraft } from '@/types/rules';

export function useRules() {
	const [rules, setRules] = useState<Rule[]>([]);
	const [loading, setLoading] = useState(true);

	// Carregar regras do armazenamento
	const loadRules = useCallback(async () => {
		setLoading(true);
		try {
			const result = (await chrome.storage.local.get(['rules'])) as { rules?: Rule[] };
			setRules(result.rules || []);
		} catch (error) {
			console.error('Erro ao carregar regras:', error);
		} finally {
			setLoading(false);
		}
	}, []);

	// Adiciona regras ao fim da lista, na ordem recebida, em uma única escrita.
	// Chamadas em sequência com o mesmo `rules` do render se sobrescreveriam e
	// só a última regra sobraria.
	const addRules = useCallback(
		async (drafts: RuleDraft[]): Promise<Rule[] | null> => {
			try {
				const now = Date.now();
				const added = drafts.map(
					({ name, enabled, stage, matchers, actions }): Rule => ({
						id: crypto.randomUUID(),
						name,
						enabled,
						stage,
						matchers,
						actions,
						createdAt: now,
						updatedAt: now,
					}),
				);

				const newRules = [...rules, ...added];
				await chrome.storage.local.set({ rules: newRules });
				setRules(newRules);
				return added;
			} catch (error) {
				console.error('Erro ao adicionar regras:', error);
				return null;
			}
		},
		[rules],
	);

	const addRule = useCallback(
		async (draft: RuleDraft): Promise<Rule | null> => {
			const added = await addRules([draft]);
			return added ? added[0] : null;
		},
		[addRules],
	);

	// Atualizar uma regra existente
	const updateRule = useCallback(
		async (id: string, updates: Partial<Omit<Rule, 'id' | 'createdAt'>>): Promise<boolean> => {
			try {
				const ruleIndex = rules.findIndex((rule) => rule.id === id);
				if (ruleIndex === -1) {
					console.error(`Regra com ID ${id} não encontrada`);
					return false;
				}

				const updatedRule: Rule = {
					...rules[ruleIndex],
					...updates,
					updatedAt: Date.now(),
				};

				const newRules = [...rules];
				newRules[ruleIndex] = updatedRule;
				await chrome.storage.local.set({ rules: newRules });
				setRules(newRules);
				return true;
			} catch (error) {
				console.error('Erro ao atualizar regra:', error);
				return false;
			}
		},
		[rules],
	);

	// Duplicar uma regra existente: cria uma nova com novo `id`, sufixo
	// "(cópia)" no nome, `enabled: false` (para evitar duplicação acidental
	// de comportamento), e a insere imediatamente após a regra original na
	// ordem do array — preservando a prioridade de matching.
	const duplicateRule = useCallback(
		async (id: string): Promise<Rule | null> => {
			try {
				const sourceIndex = rules.findIndex((rule) => rule.id === id);
				if (sourceIndex === -1) {
					console.error(`Regra com ID ${id} não encontrada`);
					return null;
				}

				const source = rules[sourceIndex];
				const now = Date.now();
				// Deep clone defensivo: evita compartilhamento de referências
				// entre original e cópia em estado in-memory antes do round-trip
				// via chrome.storage (que serializa para JSON).
				const clonedMatchers: Matcher[] = JSON.parse(JSON.stringify(source.matchers));
				const clonedActions: Action[] = JSON.parse(JSON.stringify(source.actions));

				const cloned: Rule = {
					id: crypto.randomUUID(),
					name: i18n.t('rulesLab:toast.duplicateName', { name: source.name }),
					enabled: false,
					stage: source.stage,
					matchers: clonedMatchers,
					actions: clonedActions,
					createdAt: now,
					updatedAt: now,
				};

				const newRules = [...rules];
				newRules.splice(sourceIndex + 1, 0, cloned);
				await chrome.storage.local.set({ rules: newRules });
				setRules(newRules);
				return cloned;
			} catch (error) {
				console.error('Erro ao duplicar regra:', error);
				return null;
			}
		},
		[rules],
	);

	// Remover uma regra pelo ID
	const removeRule = useCallback(
		async (id: string): Promise<boolean> => {
			try {
				const newRules = rules.filter((rule) => rule.id !== id);
				await chrome.storage.local.set({ rules: newRules });
				setRules(newRules);
				return true;
			} catch (error) {
				console.error('Erro ao remover regra:', error);
				return false;
			}
		},
		[rules],
	);

	// Alternar o estado de habilitado/desabilitado de uma regra
	const toggleRuleEnabled = useCallback(
		async (id: string): Promise<boolean> => {
			try {
				const ruleIndex = rules.findIndex((rule) => rule.id === id);
				if (ruleIndex === -1) {
					console.error(`Regra com ID ${id} não encontrada`);
					return false;
				}

				const updatedRule: Rule = {
					...rules[ruleIndex],
					enabled: !rules[ruleIndex].enabled,
					updatedAt: Date.now(),
				};

				const newRules = [...rules];
				newRules[ruleIndex] = updatedRule;
				await chrome.storage.local.set({ rules: newRules });
				setRules(newRules);
				return true;
			} catch (error) {
				console.error('Erro ao alternar estado da regra:', error);
				return false;
			}
		},
		[rules],
	);

	// Reordenar regras: move a regra `fromId` para a posição da regra `toId`.
	// Quando `position === 'before'` insere antes do alvo; `'after'` insere depois.
	// A ordem do array reflete a prioridade de matching (primeira que casa vence).
	const reorderRules = useCallback(
		async (fromId: string, toId: string, position: 'before' | 'after'): Promise<boolean> => {
			if (fromId === toId) return false;
			try {
				const fromIndex = rules.findIndex((r) => r.id === fromId);
				const toIndex = rules.findIndex((r) => r.id === toId);
				if (fromIndex === -1 || toIndex === -1) return false;

				const newRules = [...rules];
				const [moved] = newRules.splice(fromIndex, 1);
				// Recalcula índice do alvo após remoção
				const adjustedToIndex = toIndex > fromIndex ? toIndex - 1 : toIndex;
				const insertAt = position === 'after' ? adjustedToIndex + 1 : adjustedToIndex;
				newRules.splice(insertAt, 0, moved);
				if (newRules.findIndex((r) => r.id === fromId) === fromIndex) return false;

				await chrome.storage.local.set({ rules: newRules });
				setRules(newRules);
				return true;
			} catch (error) {
				console.error('Erro ao reordenar regras:', error);
				return false;
			}
		},
		[rules],
	);

	// Mover uma regra uma posição para cima ou para baixo (atalho de teclado).
	const moveRule = useCallback(
		async (id: string, direction: 'up' | 'down'): Promise<boolean> => {
			try {
				const index = rules.findIndex((r) => r.id === id);
				if (index === -1) return false;
				const target = direction === 'up' ? index - 1 : index + 1;
				if (target < 0 || target >= rules.length) return false;

				const newRules = [...rules];
				const [moved] = newRules.splice(index, 1);
				newRules.splice(target, 0, moved);
				await chrome.storage.local.set({ rules: newRules });
				setRules(newRules);
				return true;
			} catch (error) {
				console.error('Erro ao mover regra:', error);
				return false;
			}
		},
		[rules],
	);

	// Carregar regras ao montar o componente e subscrever chrome.storage.onChanged
	// para refletir escritas externas (ex: importação de regras feita pelo Rules
	// Lab) sem precisar recarregar.
	useEffect(() => {
		loadRules();

		const onChanged = (changes: Record<string, chrome.storage.StorageChange>, ns: string) => {
			if (ns !== 'local' || !changes.rules) return;
			setRules((changes.rules.newValue as Rule[] | undefined) ?? []);
		};
		chrome.storage.onChanged.addListener(onChanged);
		return () => chrome.storage.onChanged.removeListener(onChanged);
	}, [loadRules]);

	return {
		rules,
		loading,
		addRule,
		addRules,
		updateRule,
		removeRule,
		duplicateRule,
		toggleRuleEnabled,
		reorderRules,
		moveRule,
	};
}
