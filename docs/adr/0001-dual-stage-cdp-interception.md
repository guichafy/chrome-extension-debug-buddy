# 0001 — Dual-Stage CDP Interception & Two-Tab Model

- **Status**: Accepted
- **Date**: 2026-05-01
- **Sources**:
  - `docs/superpowers/specs/2026-04-27-refactor-modernization-design.md`
  - `docs/superpowers/specs/2026-05-01-pending-action-dock-global-design.md`
  - PR #73 (`feat: dual-stage interception`)

## Context

Debug Buddy must intercept, modify, mock, block, delay, and pause HTTP traffic of a user-chosen web application regardless of its HTTP client or framework, while keeping the extension UI responsive in either a dedicated tab or Chrome's Side Panel. Earlier single-stage (Response-only) interception could not modify outgoing requests before they hit the network or short-circuit calls cleanly.

## Decision

1. **Strict Two-Tab Separation**: The service worker tracks `interceptorTabId` (UI) and `targetTabId` (debugged page) independently. `chrome.debugger.attach` targets only `targetTabId`.
2. **Dual-Stage Fetch Interception**: `Fetch.enable` subscribes to both `Request` and `Response` stages, paired with `Network.enable` for accurate timing correlation via `networkId` (`NetworkTimingTracker`).
3. **Rule Schema v2 (`stage` + ordered `actions` chain)**: Each `Rule` targets either `'request'` or `'response'` and executes an ordered list of actions. Terminal actions (`mock`, `block`, `breakpoint`) end the chain and are valid only as the last action.
4. **Safe Detach Cleanup**: `stopDebugging()` must release all entries in `pendingInterceptions` before detaching the debugger so paused requests never leave the target tab hung.

## Consequences

### Positive
- Works across `fetch`, `XMLHttpRequest`, and framework clients without modifying target app code.
- Supports composable rule chains (e.g., inject auth header then mock, or delay then breakpoint).
- Accurate duration capture without corrupting `Fetch` and `Network` request ID namespaces.

### Trade-offs & Constraints
- Chrome displays the native "started debugging this browser" banner on the target tab while attached.
- Every network request on the target tab pauses briefly in CDP while rule matching runs; handler code must stay fast and never leave a `requestId` uncontinued.

## Guardrails & Verification

- Rule schema and stage/terminal validation: `app/src/types/rules.ts`, `app/src/domain/__tests__/ruleMatching.test.ts`, `app/src/domain/__tests__/rulesIO.test.ts`.
- Lifecycle and detach cleanup: `app/src/entrypoints/__tests__/background.lifecycle.test.ts`.
- Real-Chromium E2E: `app/e2e/tests/golden-path.spec.ts`, `app/e2e/tests/dual-stage.spec.ts`.
