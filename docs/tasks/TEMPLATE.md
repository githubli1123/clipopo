# Task <NNN>: <Short Title>

- **Task Type**: `Feature` | `Infra` | `Placeholder Replacement`
  > Note: If `Placeholder Replacement`, replace the target placeholder module cleanly as a whole instead of patching around its `PLACEHOLDER` comments.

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
- Desktop IPC contracts: `apps/desktop/src/shared/`
- Flow diagrams: `docs/flows/`
- Architecture decisions: `docs/adr/`
- Engineering changelog: `docs/changelog.md`

## Acceptance Criteria

- [ ] <Functional behavior / unit test requirement>
- [ ] `pnpm check` passes with 0 errors and 0 warnings
- [ ] `pnpm build` passes (required when `apps/desktop` is modified)
- [ ] `docs/changelog.md` updated under `Unreleased` (or archived into a new `Stage N` on milestone completion)

## Stop Conditions

- Do **not** bypass `tsconfig`, ESLint boundary rules, or `pre-commit` hooks (`--no-verify` is forbidden).
- Stop immediately and report in **Execution Report** if:
  1. Implementing the task requires changing `packages/shared` contracts, `docs/flows/`, or `docs/adr/` outside scope;
  2. Fixing the same test/lint/type failure fails twice.

## Execution Report (Filled by Assignee)

- **Status**: `PENDING` | `DONE` | `BLOCKED`
- **Changed files**:
- **Checks run & results**:
- **Blockers / Follow-ups**:
