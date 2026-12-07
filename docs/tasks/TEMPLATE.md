# Task <NNN>: <Short Title>

## Goal

- <Clear, single-objective outcome>

## Non-goals

- <Explicitly out-of-scope work to prevent scope creep>

## Scope

- **Allowed files**:
  - `<path/or/glob>`
- **Do not modify**:
  - `packages/shared/**` (unless explicitly listed above)
  - `eslint.config.mjs`, `tsconfig.base.json`, `.husky/**`

## Contracts & Flows

- Engineering rules: `AGENTS.md`
- Shared contracts: `packages/shared/src/`
- Flow diagrams: `docs/flows/`

## Acceptance Criteria

- [ ] <Functional behavior / unit test requirement>
- [ ] `pnpm check` passes with 0 errors and 0 warnings
- [ ] `pnpm build` passes (required when `apps/desktop` is modified)

## Stop Conditions

- Do **not** bypass `tsconfig`, ESLint boundary rules, or `pre-commit` hooks (`--no-verify` is forbidden).
- Stop immediately and report in **Execution Report** if:
  1. Implementing the task requires changing `packages/shared` contracts or `docs/flows/` outside scope;
  2. Fixing the same test/lint/type failure fails twice.

## Execution Report (Filled by Assignee)

- **Status**: `PENDING` | `DONE` | `BLOCKED`
- **Changed files**:
- **Checks run & results**:
- **Blockers / Follow-ups**:
