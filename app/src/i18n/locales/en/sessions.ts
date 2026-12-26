import type { Translation } from '../../types';
import type source from '../pt-BR/sessions';

const sessions: Translation<typeof source> = {
	page: {
		title: 'Saved sessions',
		retention: '{{saved}} / {{limit}} (retention limit)',
		empty: 'No saved sessions. Start a recording to create the first one.',
		deleteFailed: 'Could not delete the session: {{error}}',
	},
	row: {
		inProgress: 'in progress',
		recorded: 'Recorded',
		imported: 'Imported',
		export: 'Export',
		exporting: 'Exporting…',
		exportFailed: 'Export failed: {{error}}',
		notFound: 'session not found',
		delete: 'Delete',
	},
	recording: {
		label: 'Recording',
		statusAriaLabel:
			'Session: {{size}} of {{sizeLimit}} MB, {{minutes}} of {{durationLimit}} minutes',
		nearLimit: 'near the limit',
		size: 'Size',
		duration: 'Duration',
		stopHint: 'Click the switch to stop recording.',
		errors: {
			stopFailed: 'Recording save failed',
			noTargetTab: 'No target tab',
			noActiveSession: 'No active session',
		},
	},
	import: {
		button: 'Import .dbsession',
		failed: 'Import failed: {{error}}',
		unknownError: 'unknown error',
		invalidFile: 'Invalid file: {{error}}',
	},
	originWarning: {
		title: 'Session from a different origin',
		description:
			'This session was recorded on <strong>{{importedOrigin}}</strong>, but the current tab is on<strong> {{currentOrigin}}</strong>. Replay works normally, but make sure the origin is trustworthy before continuing — sessions from unknown origins may contain unexpected content.',
		continue: 'Continue',
	},
	exportDialog: {
		title: 'Export session — read first',
		description:
			'This file contains EVERYTHING that was recorded: network requests and responses (including<strong> Authorization headers and cookies</strong> when not masked), every console message (including any <strong>password, token or card number</strong> that was logged with <code>console.log</code>), and the application state. Review it before attaching it anywhere public (Jira, Slack, email).',
		maskingHeading: 'Masking applied during the recording:',
		maskingUnknown:
			'This session does not record which masking was active during the recording. Treat its content as unmasked.',
		periodStart: 'At the start of the recording',
		periodChange: 'After change {{index}}',
		maskingDisabled:
			'<strong>Warning:</strong> masking was <strong>disabled</strong>. Whatever was captured this way is in the file unredacted.',
		headers: 'Redacted headers: <strong>{{keys}} keys + {{regex}} regex</strong>',
		body: 'Body — regex applied: <strong>{{total}}</strong>',
		console: 'Console: <strong>{{state}}</strong>',
		consoleRedacting: 'redacting ({{total}} regex)',
		consoleDisabled: 'disabled for this session',
		rrweb: 'rrweb: <strong>{{state}}</strong>',
		rrwebAllInputs: 'all inputs masked',
		rrwebSensitiveOnly: 'password/cc/cvv only',
		truncatePaths: 'Truncate paths in stack traces: <strong>{{state}}</strong>',
		yes: 'yes',
		no: 'no',
		editHint:
			'Changes in <strong>Settings > Privacy</strong> only affect what is captured afterwards; they do not alter this file.',
		confirm: 'Got it, export',
	},
};

export default sessions;
