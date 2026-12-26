# Architecture Decision Records (ADRs)

This directory holds durable architectural decisions for **Debug Buddy**, distilled from design specs and implementation plans in [`docs/superpowers/`](../superpowers/).

## Why ADRs Alongside `docs/superpowers/`?

- `docs/superpowers/specs/` and `docs/superpowers/plans/` capture **point-in-time** design exploration and step-by-step execution plans. They are preserved as historical context, not continuously edited.
- `docs/adr/` captures the **current, durable architectural invariants** that remain true across releases — concise enough for any engineer or coding agent to read quickly without sifting through 50+ historical documents.

## Index

| ADR | Title | Status | Distilled From |
|---|---|---|---|
| [0001](0001-dual-stage-cdp-interception.md) | Dual-Stage CDP Interception & Two-Tab Model | Accepted | `docs/superpowers/specs/2026-04-27-refactor-modernization-design.md`, `2026-05-01-*` |
| [0002](0002-persistence-split-and-background-authority.md) | Persistence Split & Background Write Authority | Accepted | `docs/superpowers/specs/2026-04-27-refactor-modernization-design.md`, `2026-05-02-session-replay-design.md` |
| [0003](0003-ui-only-i18n-boundary.md) | UI-Only i18n Boundary & Typed Catalog Parity | Accepted | PR #107 (`feat/i18n`) |
| [0004](0004-no-fallbacks-error-visibility.md) | No Silent Fallbacks — Explicit Error Visibility | Accepted | Project-wide engineering invariant |

## Distillation Process

Follow this workflow (also available as a reusable agent skill in `.agents/skills/adr-distillation/SKILL.md`):

1. **Trigger**: Run distillation after merging a significant feature/refactor spec from `docs/superpowers/`, or when a new invariant is enforced by tests/CI.
2. **Select**: Extract only decisions that constrain future work (boundaries, schemas, security/privacy invariants, trade-offs rejected). Skip step-by-step task checklists, UI pixel tweaks, and temporary rollout steps.
3. **Author**: Copy [`_template.md`](_template.md) to `NNNN-kebab-case-title.md` (next sequential number).
4. **Cross-link**:
   - Link the source spec(s)/plan(s) under **Sources** without deleting them.
   - If the new ADR replaces an earlier one, update the old ADR's status to `Superseded by NNNN` and link both ways.
   - Add the new entry to the **Index** table above.
   - If the decision introduces a hard guardrail, wire it into an automated check (`npm run lint:ext`, unit test, or Biome/TS rule) and reference the ADR in [`AGENTS.md`](../../AGENTS.md).

## Status Lifecycle

- **Proposed** — under review; not yet enforced.
- **Accepted** — active architectural decision.
- **Superseded by NNNN** — replaced by a newer ADR (kept for history).
- **Deprecated** — no longer relevant because the feature/component was removed.
