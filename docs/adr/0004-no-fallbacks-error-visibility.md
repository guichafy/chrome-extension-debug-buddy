# 0004 — No Silent Fallbacks — Explicit Error Visibility

- **Status**: Accepted
- **Date**: 2026-04-27
- **Sources**:
  - `docs/superpowers/specs/2026-04-27-refactor-modernization-design.md`
  - Core engineering invariant across Debug Buddy

## Context

Debug Buddy is a developer debugging tool. Whenever a debugging tool fabricates plausible-looking fallback data on failure (empty body string when decoding failed, `'Unknown'` status phrase, synthetic duration, silent `Fetch.continueRequest` after a transform error, or silent default field values), it actively misleads the developer investigating a bug.

## Decision

1. **Surface Errors Instead of Fabricating Data**: Never wrap failing paths in `try { ... } catch { return defaultValue }` to hide failures. Throw or return a discriminated error result (`{ ok: false, error }`) so callers and the UI can display the failure explicitly.
2. **Validate Required Contract Fields**: Do not apply silent `||` / `??` defaults to fields required by a schema, script argument, or message contract — validate and fail fast.
3. **Explicit Opt-In for Defaults**: Only introduce a fallback/default when the product requirement explicitly calls for it (and document why).

## Consequences

### Positive
- Developers can trust that displayed response bodies, timings, headers, and rule outcomes reflect reality or explicitly report why capture/execution failed.
- Configuration and build-script errors (e.g., missing env vars in `scripts/`) fail immediately instead of silently reading wrong paths.

### Trade-offs & Constraints
- Call sites and UI views must handle error states explicitly (e.g., `captureError`, `bodyUnavailableReason`, validation errors).

## Guardrails & Verification

- Pure domain modules return discriminated results tested in `app/src/domain/__tests__/` (`jsonPatcher`, `quickMock`, `rulesIO`, `transformExecutor`).
- Build/release scripts (`app/scripts/*.mjs`, `app/scripts/build-tech-catalog.ts`) fail with non-zero exit codes on missing args/env vars.
- Missing i18n keys throw in Vitest (`app/src/i18n/testing.ts`) rather than falling back to another language.
