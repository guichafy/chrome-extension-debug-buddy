# AGENTS.md

Canonical engineering instructions for any coding agent or contributor working in this repository.

## Project

**Debug Buddy** — Manifest V3 Chrome extension (`app/manifest.json`, package `debug-buddy` in `app/package.json`) that intercepts, modifies, mocks, and pauses HTTP traffic via the Chrome DevTools Protocol (`Fetch` + `Network` domains) through `chrome.debugger`, plus Session Replay (`rrweb`) and Live Insights.

- Repository: `guichafy/chrome-extension-debug-buddy`
- Issue tracking: **GitHub Issues** (`gh issue list`). Check open issues before changing related behavior.
- Design specs & plans: `docs/superpowers/` (durable decisions are distilled into `docs/adr/`).

## Working Directory & Commands

All npm, build, lint, typecheck, and test commands run from **`app/`**, never from the repo root. CI sets `working-directory: app`.

```bash
cd app
npm install                     # install dependencies (also installs Husky git hooks via prepare)
npm run verify                  # canonical full gate: lint + typecheck + typecheck:performance + build + lint:ext + test
npm run dev                     # Vite dev server
npm run build                   # production build → app/dist/
npm run build:dev               # development build → app/dist/ (unminified, sourcemaps, standalone React DevTools hook)
npm run watch                   # rebuild on save (production mode)
npm run watch:dev               # rebuild on save (development mode for React DevTools)
npm run devtools                # launch standalone React DevTools on localhost:8097
npm run lint                    # Biome check (src + e2e)
npm run lint:fix                # Biome check --write
npm run format                  # Biome format --write
npm run typecheck               # tsc --noEmit
npm run typecheck:performance   # tsc --noEmit --project tsconfig.performance.json
npm run lint:ext                # validate dist/ MV3 manifest, assets, and i18n bundle boundaries
npm test                        # Vitest run (jsdom)
npm run test:watch              # Vitest interactive
npm run test:coverage           # Vitest coverage (v8)
npx vitest path/to/file.test.ts # single test file
npm run e2e                     # Playwright E2E against app/dist/ (requires npm run build first)
npm run perf:smoke              # quick real-Chromium performance smoke test
npm run docs:screenshots        # rebuild and regenerate docs/images/ + docs/store/
```

Never run `npm install` in the repository root — there is no root `package.json`.

## Non-Negotiable Rules

1. **No fallbacks / no silent defaults** (ADR-0004):
   - This is a debugging tool — fabricated or placeholder values hide the real bug under investigation.
   - Never add `try { ... } catch { return defaultValue }` to swallow failures. Surface errors explicitly (throw or return a typed error result) and let the caller/UI decide how to render them.
   - Never add `||` / `??` defaults on contract-required fields — validate and fail instead.
   - If you touch code near an existing silent fallback, flag it explicitly; only keep a default when explicitly approved.
2. **UI-only i18n boundary** (ADR-0003):
   - Never import `@/i18n/*` from any module reachable from `background.ts`, `offscreen`, `sandbox`, or `probe/*`. MV3 service workers forbid dynamic `import()` and `react-i18next` would bundle React into the worker.
   - Enforced automatically by `npm run lint:ext`. Shared domain modules return structured outcomes; UI layers render localized strings.
   - Never put user-facing UI strings inline: add the key to `app/src/i18n/locales/pt-BR/<namespace>.ts` (source of truth) plus all other supported locales (`tsc` + `catalogParity.test.ts` enforce parity). Keep pt-BR copy unchanged when refactoring existing strings (E2E/perf selectors match pt-BR).
3. **Two-tab model & CDP cleanup** (ADR-0001):
   - `interceptorTabId` (UI tab) and `targetTabId` (debugged tab) are strictly separate. The debugger attaches only to `targetTabId`.
   - `stopDebugging()` must release all `pendingInterceptions` before detaching, otherwise paused requests hang the target tab.
4. **Dual-stage rule invariants** (ADR-0001):
   - `Rule.stage` is `'request' | 'response'`. Terminal actions (`mock`, `block`, `breakpoint`) end the chain and are valid only in the final position.
5. **Persistence authority** (ADR-0002):
   - Background (`persistRequest` / `patchRequest`) is the sole writer for request history in IndexedDB; `useAllRequests` is read-only.
   - `chrome.storage.local` holds `rules`, `targetTabInfo`, and `uiLanguage`; background stays synced via `chrome.storage.onChanged`.
6. **Chrome Web Store policy**:
   - Production builds must contain no custom CSP or remote scripts (`mode === 'development'` guards React DevTools injection).
   - Never list framework/library names (React, Angular, Vue, etc.) in `app/manifest.json` description or `docs/store/listing.md` (triggers CWS Keyword Spam rejection).
7. **Messaging contract**:
   - `app/src/types/messages.ts` is the single source of truth for UI ↔ background message actions.

## Code Style & Quality

- **Formatting & Linting**: Biome (`app/biome.json`) is the single linter and formatter.
  - Indentation: **tabs (width 2)** (`.editorconfig` + Biome). Never switch to spaces.
  - Single quotes, trailing commas everywhere, semicolons always, print width 100, JSX double quotes.
  - `noUnusedImports` and `noUnusedVariables` are enforced as errors.
- **TypeScript**: `strict: true` (`app/tsconfig.json`). Avoid `as any` or `@ts-expect-error`; if unavoidable for loose third-party types, add a one-line justification comment.
- **Language**: Code comments and `console.*` logs in existing files are written in Portuguese-BR — match local conventions. Invariant error messages (`throw new Error(...)`) stay untranslated.
- **React**: Functional components + hooks only. Classes are reserved for stateful service wrappers (`IndexedDBServiceImpl`, `NetworkTimingTracker`).
- **Tests**: Vitest (`jsdom`, `globals: true`, `app/vitest.setup.ts` initializes i18n synchronously in `pt-BR` and throws on missing keys). Co-locate tests in `__tests__/` directories.

## Git & Release Workflow

- **Commit hooks**: Husky 9 (`.husky/`) runs `lint-staged` (Biome) on `pre-commit` and `commitlint` (Conventional Commits) on `commit-msg`.
- **Branches & PRs**: Never push feature/fix commits directly to `main`. Every push to `main` triggers `.github/workflows/release.yml`, which runs `semantic-release` and publishes new versions as GitHub Releases. Uploading to the Chrome Web Store is manual. Always work on a branch and open a PR (`Closes #<n>` when fixing an issue).
- **CI gates**: `.github/workflows/ci.yml` runs `lint`, `typecheck`, `typecheck:performance`, `build`, `lint:ext`, and `test`. `.github/workflows/e2e.yml` and `.github/workflows/performance.yml` run Chromium suites. Run `cd app && npm run verify` before finishing any code change.

## Further Reading (Progressive Disclosure)

Load these documents only when working in their area:

- [docs/architecture.md](docs/architecture.md) — full extension architecture (dual-stage CDP, timing tracker, 9 Vite entrypoints, routes, persistence, messaging, React DevTools standalone flow).
- [docs/adr/README.md](docs/adr/README.md) — Architecture Decision Records and the ADR distillation workflow from `docs/superpowers/`.
- [docs/superpowers/](docs/superpowers/) — historical and active design specs & implementation plans.
- [docs/performance.md](docs/performance.md) — real-Chromium performance suite, budgets, and baselines.
- [app/RELEASING.md](app/RELEASING.md) — automated release pipeline & manual Chrome Web Store upload.
- [docs/store/README.md](docs/store/README.md) & [docs/store/listing.md](docs/store/listing.md) — Chrome Web Store assets and copy rules.

## Reusable Agent Skills

Project skills follow the open Agent Skills specification under `.agents/skills/<name>/SKILL.md` (symlinked at `.claude/skills` for compatibility):

- `.agents/skills/shadcn/SKILL.md` — managing vendored shadcn/ui components (`app/components.json`; run CLI commands from `app/`).
- `.agents/skills/chrome-mv3-extension/SKILL.md` — MV3 constraints, CDP interception, build entrypoints, and `lint:ext` guardrails.
- `.agents/skills/i18n-catalog/SKILL.md` — adding keys/locales, CLDR plurals, and UI-only boundary checks.
- `.agents/skills/e2e-and-perf/SKILL.md` — Playwright real-Chromium E2E, `uiLanguage` pinning, and performance budgets.
- `.agents/skills/adr-distillation/SKILL.md` — distilling durable ADRs from `docs/superpowers/` specs and plans.
