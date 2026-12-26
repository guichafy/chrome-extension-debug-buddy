# 0002 — Persistence Split & Background Write Authority

- **Status**: Accepted
- **Date**: 2026-05-02
- **Sources**:
  - `docs/superpowers/specs/2026-04-27-refactor-modernization-design.md`
  - `docs/superpowers/specs/2026-05-02-session-replay-design.md`
  - GitHub Issue #4

## Context

When the React UI wrote intercepted requests to IndexedDB, navigating between routes or closing the UI tab dropped in-flight requests and caused history desynchronization between the options tab and Side Panel.

## Decision

1. **Background as Sole Writer for Captured Traffic & Sessions**:
   - `app/src/entrypoints/requestPersistence.ts` (used by `background.ts`) persists every request through `persistRequest` / `patchRequest` into IndexedDB (`debugger-extension-db`) and broadcasts `newRequest` / `requestUpdated` deltas to UI views.
   - `useAllRequests` is strictly a **read-only** consumer (initial snapshot from IndexedDB + batched 50ms live updates + coalesced resync on visibility, focus, window focus, and tab activation transitions).
2. **`chrome.storage.local` for Small Configuration State**:
   - Holds `rules`, `targetTabInfo`, `uiLanguage`, and privacy settings.
   - UI hooks (`useRules`, `LanguageSwitcher`) write configuration directly; background and other extension views subscribe to `chrome.storage.onChanged` for zero-restart synchronization.

## Consequences

### Positive
- Zero request loss when navigating routes, switching between options tab and Side Panel, or closing/reopening the UI.
- Options tab and Side Panel stay consistent without cross-tab write races.

### Trade-offs & Constraints
- UI components must never write directly to the IndexedDB `requests` store (except explicit clear actions routed through background messages).
- High-volume bursts require UI-side batching (50ms window) and TanStack Table row identity reuse to stay within frame budgets.

## Guardrails & Verification

- Request lifecycle & persistence tests: `app/src/entrypoints/__tests__/background.lifecycle.test.ts`, `app/src/hooks/__tests__/useAllRequests.batching.test.ts`, `app/src/hooks/__tests__/useAllRequests.resync.test.ts`.
- Native Side Panel resync & high-volume budgets: `app/e2e/performance/native-panel.spec.ts`, `app/e2e/performance/ui.spec.ts`, `app/e2e/performance/recording.spec.ts`.
