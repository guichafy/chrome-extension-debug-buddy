import { vi } from 'vitest';

// Event mock com registry real de listeners: permite disparar eventos
// (onDetach/onEvent/onRemoved/onMessage) e verificar paridade add/remove.
export interface ChromeEventMock<Args extends unknown[] = unknown[]> {
	addListener: ReturnType<typeof vi.fn>;
	removeListener: ReturnType<typeof vi.fn>;
	hasListener: (listener: (...args: Args) => unknown) => boolean;
	emit: (...args: Args) => void;
	listenerCount: () => number;
}

export function createChromeEventMock<Args extends unknown[] = unknown[]>(): ChromeEventMock<Args> {
	const listeners = new Set<(...args: Args) => unknown>();
	return {
		addListener: vi.fn((listener: (...args: Args) => unknown) => {
			listeners.add(listener);
		}),
		removeListener: vi.fn((listener: (...args: Args) => unknown) => {
			listeners.delete(listener);
		}),
		hasListener: (listener) => listeners.has(listener),
		emit: (...args: Args) => {
			for (const listener of [...listeners]) listener(...args);
		},
		listenerCount: () => listeners.size,
	};
}

type SendCommandTarget = { tabId?: number };
type SendCommandParams = Record<string, unknown> | undefined;

export type SendCommandHandler = (
	target: SendCommandTarget,
	method: string,
	params: SendCommandParams,
) => unknown;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function setLastError(message: string | undefined): void {
	(chrome.runtime as unknown as { lastError?: { message: string } }).lastError = message
		? { message }
		: undefined;
}

// Suporta os dois estilos usados pelo background: `await chrome.debugger.sendCommand(...)`
// (promise) e `sendDebuggerCommand` (callback + chrome.runtime.lastError).
export function createDebuggerSendCommandMock(handler: SendCommandHandler = () => ({})) {
	return vi.fn(
		(
			target: SendCommandTarget,
			method: string,
			paramsOrCallback?: SendCommandParams | ((result?: unknown) => void),
			maybeCallback?: (result?: unknown) => void,
		) => {
			const callback = typeof paramsOrCallback === 'function' ? paramsOrCallback : maybeCallback;
			const params = typeof paramsOrCallback === 'function' ? undefined : paramsOrCallback;
			const rejectWith = (error: unknown) => {
				const message = errorMessage(error);
				if (callback) {
					setLastError(message);
					try {
						callback(undefined);
					} finally {
						setLastError(undefined);
					}
					return;
				}
				return Promise.reject(error instanceof Error ? error : new Error(message));
			};
			let outcome: unknown;
			try {
				outcome = handler(target, method, params);
			} catch (error) {
				return rejectWith(error);
			}
			if (outcome instanceof Promise) {
				if (callback) {
					outcome.then(
						(value) => {
							setLastError(undefined);
							callback(value);
						},
						(error) => {
							setLastError(errorMessage(error));
							try {
								callback(undefined);
							} finally {
								setLastError(undefined);
							}
						},
					);
					return;
				}
				return outcome;
			}
			if (callback) {
				setLastError(undefined);
				callback(outcome);
				return;
			}
			return Promise.resolve(outcome);
		},
	);
}
