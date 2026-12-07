# Task Handoff Workflow (`docs/tasks/`)

Use this directory to delegate scoped implementation tasks (such as UI pages, adapter plumbing, or test expansion) to external agents like **智作 CLI / IDE 插件** while keeping architecture boundaries locked.

## 3-Step Handoff Loop

1. **Plan & Contract (AGY)**: Define or update contracts in `packages/shared` and `docs/flows/`, then create `docs/tasks/<NNN>-<slug>.md` from `TEMPLATE.md`.
2. **Execute & Verify (智作)**: Run the task sheet in 智作, implement only within `Allowed files`, and pass `pnpm check` (plus `pnpm build` if `apps/desktop` is touched).
3. **Review or Escalate (AGY)**: Review key diffs (`packages/shared`, `packages/core`, security/auth paths) and commit green checkpoints. If 智作 hits a stop condition (e.g. 2 failed fix attempts or needs a contract change), hand back to AGY.

## Copy-Paste Starter Prompt for 智作

```text
请先阅读根目录的 AGENTS.md 和任务单 docs/tasks/<NNN>-<slug>.md。
严格遵守任务单中的 Allowed files、Do not modify 和 Stop Conditions。
完成实现后必须运行 pnpm check（若改动了 apps/desktop 还需运行 pnpm build）直至全部通过，并在任务单末尾填写 Execution Report。
```
