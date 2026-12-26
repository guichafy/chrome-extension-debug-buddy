// Shell da aplicação: sidebar, header, métricas de rede e seletor de idioma.
const layout = {
	nav: {
		section: 'Principal',
		commandCenter: 'Command Center',
		rulesLab: 'Rules Lab',
		sessions: 'Sessões',
		privacy: 'Privacidade',
	},
	sidebar: {
		logoAlt: 'Logo',
		contribute: 'GitHub',
		copyright: '© 2026',
		version: 'Versão {{version}}',
	},
	language: {
		label: 'Idioma',
		saveError: 'Não foi possível salvar o idioma: {{message}}',
	},
	header: {
		selectTab: 'Selecionar Aba',
		tabUnavailableSelectAnother: 'Aba indisponível — selecionar outra',
		tabUnavailableAriaLabel: 'Aba indisponível: {{title}}. Clique para selecionar outra.',
		previouslySelectedTab: 'aba selecionada anteriormente',
		tabNoLongerAvailable: 'Aba não está mais disponível',
		lastTab: 'Última aba: {{title}}',
		clickToSelectNewTab: 'Clique para selecionar uma nova aba.',
		stopToSwitchTab: 'Pare a análise para trocar de aba.',
		startAnalysis: 'Iniciar Análise',
		stopAnalysis: 'Parar Análise',
		liveInsights: 'Live Insights',
		liveInsightsDescription: 'Detecções de stack e recomendações em tempo real para a aba alvo.',
	},
	metrics: {
		active: 'Análise ativa',
		inactive: 'Análise parada',
		ttfb: 'TTFB médio {{value}} ms',
		failed: 'Falhas (HTTP ou captura) · {{total}}',
		noRequestsYet: 'Sem requests ainda',
		requests_one: '{{count}} requests',
		requests_many: '{{count}} requests',
		requests_other: '{{count}} requests',
		requestsTooltip: 'Total de requisições capturadas pela sessão atual de análise.',
		transferred: '{{value}} transferred',
		transferredTooltip:
			'Bytes recebidos no fio (transferSize do CDP). Inclui headers e payload comprimido quando aplicável.',
		resources: '{{value}} resources',
		resourcesTooltip:
			'Soma dos response bodies decodificados que a extensão capturou. Bodies binários ou acima do cap não contam (viram bodyUnavailableReason).',
	},
	actionError: {
		dismiss: 'Fechar aviso',
		analysisActive: 'A análise está ativa em outra aba. Pare a análise antes de trocar a aba alvo.',
		selectTab: 'Não foi possível selecionar a aba: {{error}}',
		readHistory: 'Não foi possível carregar o histórico. {{error}}',
		readDetails: 'Não foi possível carregar a requisição. {{error}}',
		clearHistory: 'Não foi possível limpar o histórico. {{error}}',
		releasePending: 'A request pausada não foi liberada: {{error}}',
	},
	dock: {
		ignoreAllResult: '{{succeeded}} ignorada(s) com sucesso, {{failed}} falha(s):\n{{detail}}',
	},
};

export default layout;
