---
name: i18n-catalog
description: Managing UI translations, typed i18next catalogs, CLDR plural rules, and the UI-only i18n boundary in Debug Buddy. Use when adding/editing user-facing copy, creating namespaces, or adding a new language.
---

# i18n Catalog Workflow (Debug Buddy)

## Rules

1. **UI-only boundary**: Only extension UI pages (`options`, `sidepanel`) and UI-only modules may import `@/i18n/*`. Never import i18n in code reachable from `background.ts`, `offscreen`, `sandbox`, or `probe/*`. Shared domain modules return structured outcome codes; UI formats them.
2. **Source of truth**: `app/src/i18n/locales/pt-BR/<namespace>.ts` defines the canonical keys. Every other locale is typed with `Translation<typeof source>` (`app/src/i18n/types.ts`).
3. **No inline UI copy**: Never hardcode visible UI text in components.
4. **No fallback language**: `fallbackLng: false`. Missing keys render visibly as `namespace:key` at runtime and throw in Vitest.
5. **Preserve existing pt-BR strings during refactors**: E2E and performance selectors match pt-BR UI copy.

## Adding or Editing Keys

1. Add the camelCase key (no `_`, reserved for plural suffixes) to `app/src/i18n/locales/pt-BR/<namespace>.ts`.
2. Add the matching key to every other locale (`app/src/i18n/locales/en/<namespace>.ts`, etc.).
3. Plurals driven by `count`:
   - English: `_one`, `_other`
   - Portuguese (CLDR): `_one`, `_many`, `_other` (`_zero` optional when preserving "0 abas"-style copy)
4. Use `{{var}}` for interpolation and `<Trans>` with named tags for inline markup.
5. In React components call `useTranslation('<namespace>')`; in UI-only non-React modules call `i18n.t(...)` from `@/i18n/instance` inside getters/functions so language switches take effect dynamically.

## Adding a New Language

1. Copy `app/src/i18n/locales/en/` to `app/src/i18n/locales/<lang>/` and translate all values.
2. Register `<lang>` in `SUPPORTED_LANGUAGES` and `LANGUAGE_NATIVE_NAMES` (`app/src/i18n/languages.ts`).
3. Run `cd app && npm run typecheck` — follow compiler errors to register the lazy loader in `app/src/i18n/ui.ts`, test setup in `app/src/i18n/testing.ts`, and `catalogParity.test.ts`.

## Verification

```bash
cd app
npm run typecheck
npx vitest src/i18n/__tests__/catalogParity.test.ts
npm run build && npm run lint:ext
```
