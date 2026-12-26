import type { Translation } from '../../types';
import type source from '../pt-BR/common';

const common: Translation<typeof source> = {
	actions: {
		cancel: 'Cancel',
		close: 'Close',
		save: 'Save',
		reload: 'Reload',
		toggleSidebar: 'Toggle Sidebar',
	},
	errors: {
		unknown: 'Unknown error',
		unknownApplyEdit: 'Unknown error while applying the edit.',
		noResponse: 'No response',
		pageCrashed: 'This screen failed',
		pageCrashedHint:
			'Interception keeps running. Use the menu to open another screen or reload this page.',
	},
};

export default common;
