import type { Translation } from '../../types';
import type source from '../pt-BR/layout';

const layout: Translation<typeof source> = {
	nav: {
		section: 'Main',
		commandCenter: 'Command Center',
		rulesLab: 'Rules Lab',
		sessions: 'Sessions',
		privacy: 'Privacy',
	},
	sidebar: {
		logoAlt: 'Logo',
		contribute: 'GitHub',
		copyright: '© 2026',
		version: 'Version {{version}}',
	},
	language: {
		label: 'Language',
		saveError: 'Could not save the language: {{message}}',
	},
	header: {
		selectTab: 'Select Tab',
		tabUnavailableSelectAnother: 'Tab unavailable — select another',
		tabUnavailableAriaLabel: 'Tab unavailable: {{title}}. Click to select another one.',
		previouslySelectedTab: 'previously selected tab',
		tabNoLongerAvailable: 'Tab is no longer available',
		lastTab: 'Last tab: {{title}}',
		clickToSelectNewTab: 'Click to select a new tab.',
		stopToSwitchTab: 'Stop the analysis to switch tabs.',
		startAnalysis: 'Start Analysis',
		stopAnalysis: 'Stop Analysis',
		liveInsights: 'Live Insights',
		liveInsightsDescription: 'Real-time stack detections and recommendations for the target tab.',
	},
	metrics: {
		active: 'Analysis active',
		inactive: 'Analysis stopped',
		ttfb: 'Avg TTFB {{value}} ms',
		failed: 'Failures (HTTP or capture) · {{total}}',
		noRequestsYet: 'No requests yet',
		requests_one: '{{count}} request',
		requests_other: '{{count}} requests',
		requestsTooltip: 'Total requests captured by the current analysis session.',
		transferred: '{{value}} transferred',
		transferredTooltip:
			'Bytes received over the wire (CDP transferSize). Includes headers and compressed payload when applicable.',
		resources: '{{value}} resources',
		resourcesTooltip:
			'Sum of the decoded response bodies captured by the extension. Binary bodies or bodies above the cap are not counted (they become bodyUnavailableReason).',
	},
	actionError: {
		dismiss: 'Dismiss message',
		analysisActive:
			'The analysis is running on another tab. Stop it before switching the target tab.',
		selectTab: 'Could not select the tab: {{error}}',
		readHistory: 'Could not load request history. {{error}}',
		readDetails: 'Could not load the request. {{error}}',
		clearHistory: 'Could not clear request history. {{error}}',
		releasePending: 'The paused request was not released: {{error}}',
	},
	dock: {
		ignoreAllResult: '{{succeeded}} ignored successfully, {{failed}} failed:\n{{detail}}',
	},
};

export default layout;
