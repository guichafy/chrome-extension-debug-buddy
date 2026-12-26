import { useCallback, useEffect, useState } from 'react';
import { i18n } from '@/i18n/instance';
import { sessionStore } from '@/lib/session/storage';
import type { Session } from '@/lib/session/types';

export function useSessions(): {
	sessions: Session[];
	refresh: () => Promise<void>;
	deleteSession: (id: string) => Promise<void>;
} {
	const [sessions, setSessions] = useState<Session[]>([]);

	const refresh = useCallback(async () => {
		const list = await sessionStore.list();
		setSessions(list);
	}, []);

	const deleteSession = useCallback(
		async (id: string) => {
			const res = await chrome.runtime.sendMessage({ action: 'deleteSession', sessionId: id });
			if (!res?.ok) throw new Error(res?.error ?? i18n.t('common:errors.noResponse'));
			await refresh();
		},
		[refresh],
	);

	useEffect(() => {
		void refresh();
		// Re-read a cada 5s pra capturar novas sessions criadas em background
		const interval = window.setInterval(() => {
			void refresh();
		}, 5000);
		return () => clearInterval(interval);
	}, [refresh]);

	return { sessions, refresh, deleteSession };
}
