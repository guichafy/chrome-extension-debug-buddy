---
name: chrome-mv3-extension
description: Chrome Manifest V3 constraints, dual-stage CDP interception rules, Vite build entrypoints, and Chrome Web Store guardrails for Debug Buddy. Use when modifying background.ts, manifest.json, content scripts, offscreen/sandbox, Vite config, or permissions.
---

# Chrome MV3 Extension (Debug Buddy)

## Runtime Context Boundaries

1. **Service Worker (`app/src/entrypoints/background.ts`)**:
   - No DOM access, no dynamic `import()`, no `eval`.
   - Must NEVER statically or transitively import `@/i18n/*` or React.
   - Authority for `targetTabId`, `pendingInterceptions`, CDP lifecycle, IndexedDB writes (`persistRequest` / `patchRequest`), and session recording.
   - `stopDebugging()` must release every entry in `pendingInterceptions` before `chrome.debugger.detach`.
2. **Content Scripts (`app/src/probe/{main,bridge,rrwebRecorder}.ts`)**:
   - MV3 content scripts do not support ESM imports; `app/vite-plugins/inlineContentScripts.ts` re-bundles them into standalone IIFEs after Vite finishes.
   - Keep `probe-main.js` lean (uses `app/src/lib/insights/catalog/lean`).
   - Must stay idle until interception/recording starts for that tab.
3. **Offscreen + Sandbox (`app/offscreen.html`, `app/sandbox.html`)**:
   - Used exclusively for isolated execution of user-defined JS transform scripts.
4. **Build Entrypoints (`app/vite.config.mts` — Vite 8 / Rolldown)**:
   - Output `entryFileNames: '[name].js'` is mandatory so `manifest.json` resolves `background.js` and content scripts.
   - Keep `charset: 'ascii'` in `app/vite-plugins/inlineContentScripts.ts` so Chrome's UTF-8 content-script loader never rejects U+FFFE literals bundled via `rrweb`/PostCSS.
   - Dev-only React DevTools injection (`http://localhost:8097` + custom CSP) MUST stay gated by `mode === 'development'`.

## Chrome Web Store Policy

- Never add framework/library lists (React, Angular, Vue, etc.) to `app/manifest.json` `description` or `docs/store/listing.md`.
- Keep permissions minimal (`debugger`, `storage`, `sidePanel`, `offscreen`, `scripting`, `host_permissions: <all_urls>`).
- Version must match `1–4` dot-separated integers (no pre-release tags).

## Verification

Always run from `app/`:

```bash
npm run build && npm run lint:ext
```

`lint:ext` (`app/scripts/validate-extension.mjs`) validates `dist/manifest.json`, required HTML/script/icon assets, CWS version format, and guarantees zero `i18next` leakage into the service worker or content scripts.
