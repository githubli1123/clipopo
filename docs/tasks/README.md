# Task Handoff Workflow (`docs/tasks/`)

Use this directory to delegate scoped implementation tasks (such as UI pages, adapter plumbing, or test expansion) to external agents like **Zhizuo CLI / IDE plugin** while keeping architecture boundaries locked.

## 3-Step Handoff Loop

1. **Plan & Contract (AGY)**: Define or update contracts in `packages/shared` and `docs/flows/`, then create `docs/tasks/<NNN>-<slug>.md` from `TEMPLATE.md`.
2. **Execute & Verify (Zhizuo)**: Run the task sheet in Zhizuo, implement only within `Allowed files`, and pass `pnpm check` (plus `pnpm build` if `apps/desktop` is touched).
3. **Review or Escalate (AGY)**: Review key diffs (`packages/shared`, `packages/core`, security/auth paths) and commit green checkpoints. If Zhizuo hits a stop condition (e.g. 2 failed fix attempts or needs a contract change), hand back to AGY.

## Copy-Paste Starter Prompt for Zhizuo

```text
Read AGENTS.md and docs/tasks/<NNN>-<slug>.md first.
Strictly follow Allowed files, Do not modify, and Stop Conditions in the task sheet.
After implementation, run pnpm check (and pnpm build if apps/desktop was modified) until everything passes, then fill out the Execution Report section at the bottom of the task sheet.
```
