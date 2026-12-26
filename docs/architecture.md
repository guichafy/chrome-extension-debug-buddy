# Debug Buddy Architecture

Detailed technical reference for Debug Buddy (`v0.15.0+`). For high-level rules and commands, see [`AGENTS.md`](../AGENTS.md). Durable architectural decisions are recorded in [`docs/adr/`](adr/README.md).

## 1. Execution Contexts & Two-Tab Model

Debug Buddy is a Manifest V3 Chrome extension spanning five runtime contexts:

| Context | Entrypoint(s) | Role |
|---|---|---|
| **Service Worker (Background)** | `app/src/entrypoints/background.ts` | Single authority for CDP attachment, interception pipeline, session recording orchestration, and IndexedDB writes. |
| **Extension UI (Tab & Side Panel)** | `app/options.html` (`entrypoints/options/main.tsx`), `app/sidepanel.html` (`entrypoints/sidepanel/main.tsx`) | Shared React 19 app (`src/routes.tsx`). Options opens via toolbar action click or extension options; Side Panel runs docked in Chrome's native side panel. |
| **Offscreen Document + Sandbox** | `app/offscreen.html`, `app/sandbox.html` | Executes user-authored advanced JS transform scripts inside a sandboxed iframe (`IFRAME_SCRIPTING` reason; MV3 service workers forbid `eval`/unsafe code execution). Created on demand and closed via `chrome.offscreen.closeDocument()` when debugging ends, rules no longer need it, or after 30s idle. |
| **Page Probe (`MAIN` + `ISOLATED`)** | `app/src/probe/main.ts`, `app/src/probe/bridge.ts` | Detects technologies (lean catalog) and navigation/XHR signals in the target page; stays idle until analysis starts for that tab. |
| **Session Recorder (`ISOLATED`)** | `app/src/probe/rrwebRecorder.ts` | Captures DOM snapshots/mutations via `rrweb` when recording is enabled during analysis. |

The background tracks two distinct tab IDs:
- `interceptorTabId` — the tab where the options React UI runs.
- `targetTabId` — the tab chosen by the user for debugging (persisted in `chrome.storage.local.targetTabInfo`).

The debugger attaches **only** to `targetTabId`. Closing `interceptorTabId` stops debugging automatically via `chrome.tabs.onRemoved` (unless running from Side Panel).

## 2. Dual-Stage Interception Flow (CDP)

`startDebugging()` calls `chrome.debugger.attach({ tabId }, '1.3')`, enables `Network.enable` (timing capture), and enables `Fetch.enable` with two intercept patterns:
- `requestStage: 'Request'` (before the request leaves the browser)
- `requestStage: 'Response'` (after the server responds)

Each `Fetch.requestPaused` event routes by the presence of `responseStatusCode`. An event with `responseErrorReason` means the network failed: `handleNetworkFailure` records it with `status: 0` and lets Chrome deliver the error, without running rules.

### Request Stage (`responseStatusCode === undefined`)
1. `findMatchingRulesChain(rules, 'request', input)` returns the ordered chain of matching `stage === 'request'` rules, truncated at the first terminal action (`mock`, `block`, or `breakpoint`).
2. `executeChain(...)` runs each action in order:
   - `requestModify` — rewrites URL, method, headers (`applyHeaderOps`), and/or body (`applyBodyOperations`).
   - `requestDelay` — waits `timeMs`.
   - `block` (terminal) — calls `Fetch.failRequest`.
   - `mock` (terminal) — calls `Fetch.fulfillRequest` without hitting the network.
   - `breakpoint` (terminal) — persists the request with `status: 0` and `isWaiting: true`, then enqueues in `pendingInterceptions` (UI opens `EditRequestSheet`).
3. `diffRequestSnapshots(...)` records `RequestModificationSnapshot`. Terminal actions attach it directly; chains that continue to the network store it in `requestStageEffects` to merge when the Response stage arrives.
4. Non-terminal paths finish with `Fetch.continueRequest`.

### Response Stage (`typeof responseStatusCode === 'number'`)
1. `findMatchingRulesChain(rules, 'response', input)` + `processStageChain(...)` build the ordered plan, exactly as in the Request stage.
2. The body is captured via `Fetch.getResponseBody` (skipped when the plan ends in `mock`) and decoded by `decodeBodyBytes`, which marks it as `text` or `binary` (`bodyEncoding`).
3. `runResponseChain(...)` calls `executeChain(...)`:
   - `responseModify` — status, headers, and/or body.
   - `transform` — declarative JSON patch ops or a sandboxed script (offscreen/sandbox).
   - `mock` (terminal) — `Fetch.fulfillRequest`, discarding the original response.
   - `breakpoint` (terminal) — marks `isWaiting: true` and enqueues in `pendingInterceptions` (UI opens `EditResponseSheet`).
   - An empty plan is a pass-through (`Fetch.continueRequest`).
4. Unmodified bytes are never re-sent: `buildResponseFulfillParams` omits `body` when it did not change, so Chrome reuses the original.
5. The persisted record keeps the server response in `response.*` and the rule changes in `responseModified`. Entries in `requestStageEffects` (applied types, delay, `requestModified`) are merged in.
6. A failing action aborts the request (`Fetch.failRequest`) and is recorded in `captureError`.

Each queue entry (`QueuedInterception`) also carries `original`, the state Chrome holds. Every release path (approve, edit, disabled rule, `stopDebugging()`) goes through `cdpRelease.ts`, which diffs against it so changes made before a breakpoint are not lost.

An entry whose request the browser already ended (page abort or navigation) is dropped from the queue and the reason goes to `captureError`. A command on such an entry returns `errorCode: 'interception_gone'`.

`stopDebugging()` releases all pending entries in `pendingInterceptions` before calling `chrome.debugger.detach`.

### Real-Time Duration Capture

`Fetch` and `Network` use separate CDP `requestId` namespaces; correlation uses `Fetch.requestPaused.networkId` (= `Network.requestWillBeSent.requestId`). Because `Fetch.requestPaused` fires before `Network.loadingFinished`, `NetworkTimingTracker` (`app/src/lib/networkTiming.ts`) buffers timestamps across the 4-event allowlist (`requestWillBeSent`, `responseReceived`, `loadingFinished`, `loadingFailed`, FIFO-capped at 2000 entries) and emits `onDurationReady(fetchRequestId, durationMs)` once linked. Background patches the stored request via `patchRequest` and broadcasts `requestUpdated`.

## 3. Rule Schema (v2 Dual-Stage)

Defined in `app/src/types/rules.ts`:

```ts
interface Rule {
	id: string;
	name: string;
	enabled: boolean;
	stage: 'request' | 'response';
	matchers: Matcher[];
	actions: Action[];
	createdAt: number;
	updatedAt: number;
}
```

Valid `Action.type` values: `'requestModify' | 'responseModify' | 'requestDelay' | 'transform' | 'mock' | 'block' | 'breakpoint'`.
- Stage compatibility is declared in `REQUEST_STAGE_ACTIONS` / `RESPONSE_STAGE_ACTIONS`.
- Terminal actions (`mock`, `block`, `breakpoint`) stop chain execution and are valid only as the last action.

## 4. Persistence Split

- **`chrome.storage.local`**: `rules`, `targetTabInfo`, `uiLanguage`, privacy configuration. `useRules` reads and writes `rules` directly; background subscribes to `chrome.storage.onChanged` to keep its in-memory rule set synchronized without restart.
- **In-memory (background)**: `pendingInterceptions`, `allRequests` (cache), `isDebugging`, `attachedTabId`, `requestStageEffects`.
- **IndexedDB (`debugger-extension-db`)**: Shared database opened concurrently by background and UI (`app/src/lib/indexedDB.ts` and `app/src/lib/session/storage.ts`).
  - Background is the **sole writer** for requests (`persistRequest`, `patchRequest`) and session recordings.
  - A session stores in `captureRedaction` the redaction settings that applied at the start of the recording and each change made during it. Redaction runs at capture time, so later settings do not change a stored session.
  - The UI reads a session directly from IndexedDB to generate its `.dbsession` export, which avoids the extension message size limit. Import still goes through a message to the background.
  - `useAllRequests` is a **pure reader**: loads from IndexedDB on mount, applies `newRequest` / `requestUpdated` broadcasts (batched in 50ms windows), and resyncs from IndexedDB on `visibilitychange`, `window.focus`, `chrome.windows.onFocusChanged`, and `chrome.tabs.onActivated` transitions (coalesced in 50ms windows to cover the native Side Panel).

## 5. Messaging Contract

All UI ↔ background action types live in `app/src/types/messages.ts`.
- **UI → Background**: `chrome.runtime.sendMessage({ action, ... })`.
- **Background → UI**: `broadcastToUI` targets the options tab and broadcasts to extension views (including Side Panel) for live updates (`newRequest`, `requestUpdated`, `newPendingResponse`, `targetTabSelected`, `openSelectTabDialog`, recording/insights events).

## 6. Frontend Structure & Routes

`app/src/routes.tsx` uses `react-router-dom` `createHashRouter` (required for `chrome-extension://` URLs) with lazy-loaded pages under `Layout`:

- `/command-center` (default index redirect) — live traffic table (TanStack Table + row identity caching), filter bar, request inspector, modifications diff, and pending breakpoint dock (`EditRequestSheet` / `EditResponseSheet`).
- `/rules-lab` — rule list, priority ordering, import/export, presets, and 4-step rule editor wizard.
- `/sessions` — recorded sessions list, `.dbsession` export/import.
- `/replay/:sessionId` — `rrweb-player` playback synced with network/console/navigation timeline, Requests tab, and Recommendations.
- `/settings/privacy` — redaction rules (headers, bodies, console, inputs, domains, stack paths, retention).
- Legacy redirects: `/pending` → `/command-center?filter=state:pending`; `/requests` & `/request-history` → `/command-center`.

Key source directories under `app/src/`:
- `entrypoints/` — `background.ts` (plus sibling modules `backgroundState.ts`, `debugLifecycle.ts`, `requestPersistence.ts`, `offscreenTransform.ts`), `options/`, `sidepanel/`, `offscreen/`, `sandbox/`.
- `pages/`, `components/`, `hooks/` — React UI (shadcn/ui primitives in `components/ui/`, Tailwind CSS v4 tokens in `styles/globals.css`).
- `domain/` — pure domain logic (HTTP semantics, JSON patcher, rule matching/reachability/presets/IO, modification diff, transform execution).
- `lib/` — shared services (`indexedDB`, `networkTiming`, `interceptionPipeline`, `filterMatching`, `insights/`, `session/`).
- `probe/` — injected content scripts (`main.ts`, `bridge.ts`, `rrwebRecorder.ts`, `detectors/`).
- `i18n/` — UI-only i18next setup and typed locale catalogs (`pt-BR` source of truth, `en`).
- `types/` — shared contracts (`messages`, `rules`, `intercepted`, `filters`).

## 7. Build Pipeline (Vite 8 / Rolldown)

`app/vite.config.mts` configures **9 Rolldown entry points** with `entryFileNames: '[name].js'`:

- HTML entries: `options` (`options.html`), `sidepanel` (`sidepanel.html`), `sandbox` (`sandbox.html`), `offscreen` (`offscreen.html`)
- Script entries: `background`, `main` (`entrypoints/options/main.tsx`), `probe-main`, `probe-bridge`, `rrweb-recorder`

Custom build plugins (`app/vite-plugins/`):
- `rrwebPlayerRawResolver.ts` — resolves `rrweb-player-umd?raw` and `rrweb-player-css?raw` for offline standalone viewer HTML export.
- `inlineContentScripts.ts` — post-bundles `probe-main.js`, `probe-bridge.js`, and `rrweb-recorder.js` as self-contained esbuild IIFEs with `charset: 'ascii'` (MV3 `content_scripts` do not support ESM imports, and pure-ASCII escaping prevents Chrome's strict UTF-8 loader from rejecting U+FFFE literals bundled via `rrweb`/PostCSS).
- `vite-plugin-static-copy` — copies `manifest.json` and `images/` into `dist/`.

### Debugging Extension UI with Standalone React DevTools

Chrome's React Developer Tools extension cannot inspect `chrome-extension://` pages. Development builds (`npm run build:dev` / `npm run watch:dev`) inject `<script src="http://localhost:8097"></script>` into `options.html` and `sidepanel.html` and relax `content_security_policy.extension_pages` in `dist/manifest.json` **only when `mode === 'development'`**:

1. Terminal A: `cd app && npm run devtools` (launches standalone `react-devtools@8.0.0`).
2. Terminal B: `cd app && npm run watch:dev`.
3. Reload unpacked `app/dist/` in `chrome://extensions` and open the UI.

## 8. Testing & Validation

- **Unit/Component (`npm test`)**: Vitest + jsdom (`app/vitest.setup.ts` mocks `chrome.*`, `fake-indexeddb`, Radix DOM APIs, and initializes i18n synchronously in `pt-BR` with missing keys throwing).
- **Extension Shape (`npm run lint:ext`)**: `app/scripts/validate-extension.mjs` validates `dist/manifest.json`, entrypoints, icons, `web_accessible_resources`, CWS version format, permissions, walks the static import graph to guarantee `i18next` never leaks into `background.js` or content scripts, and blocks `_test*` test-only helpers from leaking into `src/entrypoints/background.ts` or `dist/background.js`.
- **E2E (`npm run e2e`)**: Playwright against built `app/dist/` in full Chromium (`headless: false`; Linux CI uses `xvfb-run`). Pins `uiLanguage: 'pt-BR'` by default and emits visual evidence PNGs into `app/e2e/evidence/`.
- **Performance (`npm run perf` / `perf:soak`)**: Real-Chromium latency, heap, DOM node, and recording integrity budgets — see [`docs/performance.md`](performance.md).
