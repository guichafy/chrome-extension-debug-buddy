---
name: adr-distillation
description: Process for distilling durable Architecture Decision Records (ADRs) from design specs and implementation plans in docs/superpowers/ into docs/adr/. Use after landing major architectural features/refactors or when consolidating historical specs.
---

# ADR Distillation Process

`docs/superpowers/specs/` and `docs/superpowers/plans/` preserve point-in-time design exploration and execution plans. `docs/adr/` stores compact, evergreen architectural decisions so contributors and agents can understand active invariants quickly.

## When to Distill

Distill a new ADR when a merged spec/refactor establishes or changes:
- Runtime boundaries (e.g., service worker vs UI vs content script vs offscreen/sandbox)
- Data schemas, persistence authority, or storage formats
- Security, privacy, or Chrome Web Store compliance invariants
- Cross-cutting engineering contracts (e.g., error handling, i18n, performance budgets)

Do NOT create ADRs for isolated bug fixes, UI spacing tweaks, or temporary migration steps.

## Procedure

1. Read the source spec(s) in `docs/superpowers/specs/` and verify the **actual implemented code** matches (never copy speculative plan details that changed during implementation).
2. Pick the next sequential number in `docs/adr/` (`NNNN-kebab-case-title.md`) using `docs/adr/_template.md`.
3. Fill every section concisely:
   - **Status / Date / Sources** (link original `docs/superpowers/` file(s) and PR/issue numbers).
   - **Context** (problem and constraints).
   - **Decision** (crisp numbered invariants).
   - **Consequences** (positive outcomes + trade-offs).
   - **Guardrails & Verification** (exact tests, scripts, or CI checks enforcing the decision).
4. If this supersedes an older ADR, update the old ADR status to `Superseded by NNNN` and cross-link both files.
5. Update the index table in `docs/adr/README.md`.
6. If the ADR introduces a repository-wide non-negotiable rule, add a concise bullet referencing `ADR-NNNN` in `AGENTS.md`.
7. Leave the original files in `docs/superpowers/` intact as historical record.
