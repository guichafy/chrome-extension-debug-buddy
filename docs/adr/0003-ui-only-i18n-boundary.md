# 0003 — UI-Only i18n Boundary & Typed Catalog Parity

- **Status**: Accepted
- **Date**: 2026-11-01
- **Sources**:
  - PR #107 (`feat(i18n): suporte multi-idioma na UI`)
  - GitHub Issue #3

## Context

Debug Buddy supports multiple UI languages (`pt-BR` and `en`) with lazy-loaded locale chunks to keep initial bundle sizes small. However, Manifest V3 service workers forbid dynamic `import()`, and importing `react-i18next` from shared domain modules would pull React and i18next into `background.js` and content scripts.

## Decision

1. **Strict UI-Only Import Boundary**: `@/i18n/*` may only be imported by UI entrypoints (`options`, `sidepanel`) and UI-only modules. It must never be reachable from `background.ts`, `offscreen`, `sandbox`, or `probe/*`.
2. **Structured Domain Outputs**: Shared modules in `domain/` and `lib/` return structured codes/outcomes rather than localized strings; UI components format them via `useTranslation()` / `i18n.t()`.
3. **Compile-Time & Test-Time Catalog Parity**:
   - `app/src/i18n/locales/pt-BR/<namespace>.ts` is the source of truth.
   - All other locales are typed with `Translation<typeof source>` so `tsc` fails on any missing or extra key.
   - No fallback language (`fallbackLng: false`): missing keys render visibly as `namespace:key` in runtime and throw in Vitest.

## Consequences

### Positive
- Service worker and content scripts remain lean and MV3-compliant.
- Adding a key or a new locale is type-checked end-to-end with zero silent untranslated fallbacks.

### Trade-offs & Constraints
- Text generated inside the service worker (recommendation summaries, capture errors, message errors) currently remains untranslated until converted to structured error/recommendation payloads.
- Playwright E2E/perf suites pin `uiLanguage: 'pt-BR'` before opening extension pages to keep selectors deterministic.

## Guardrails & Verification

- Static bundle boundary check: `npm run lint:ext` (`app/scripts/validate-extension.mjs` walks `background.js` and all `content_scripts` and fails if `i18next` appears).
- Catalog parity (CLDR plurals, interpolation vars, `<Trans>` tags, empty strings): `app/src/i18n/__tests__/catalogParity.test.ts`.
- UI language switching & Side Panel sync E2E: `app/e2e/tests/i18n.spec.ts`.
