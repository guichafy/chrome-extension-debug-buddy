---
name: e2e-and-perf
description: Running and updating real-Chromium Playwright E2E tests, visual evidence captures, and performance regression suites in Debug Buddy. Use when running E2E/performance tests, diagnosing Playwright extension failures, or updating performance budgets.
---

# E2E & Performance Suites (Debug Buddy)

## Prerequisites

Playwright loads the built unpacked extension from `app/dist/`. Always build first:

```bash
cd app
npm run build
```

All extension tests launch full Chromium with `headless: false` (`chromium-headless-shell` cannot load MV3 extensions). On headless Linux runners, wrap commands with `xvfb-run --auto-servernum`.

## Commands

```bash
cd app
npm run e2e                     # Golden Path, dual-stage, permissions, i18n E2E suite
npm run e2e:headed              # Visible Chromium window
npm run e2e:ui                  # Interactive Playwright UI
npm run typecheck:performance   # Typecheck performance harness
npm run perf:smoke              # Fast real-recording smoke test
npm run perf                    # Full short performance scenarios (excludes @soak)
npm run perf:soak               # Includes real 10min/30min and 50MiB soak scenarios (~65min)
npm run docs:screenshots        # Rebuild and regenerate docs/images/ and docs/store/
```

## Key Conventions

- **Locale pinning**: `launchExtensionContext` seeds `uiLanguage: 'pt-BR'` in `chrome.storage.local` before opening extension pages because Playwright emulates `en-US`. Pass `{ uiLanguage: 'en' }` or `{ uiLanguage: null }` only when explicitly testing English or browser-locale fallback.
- **No retries in performance tests**: `perf` runs with `--retries=0` and preserves first-run evidence. Never relax budgets in `docs/performance.md` or specs without investigating root cause and documenting measurements.
- **Evidence**: Green `npm run e2e` runs regenerate 6 PNGs in `app/e2e/evidence/` (gitignored; attached to GitHub Releases by `release.yml`).
- **Diagnostics**: To verify the performance gate catches regressions locally (never in CI), run with `PERF_INJECT_REGRESSION=1` against a single test using `--output=/tmp/...`.
