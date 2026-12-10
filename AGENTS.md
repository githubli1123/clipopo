# clipopo Engineering Rules

## Workspace Map

- `packages/shared`: Pure cross-platform contracts (`ResultEnvelope`, error codes, health, sync, blob, redact). Zero internal or runtime platform dependencies.
- `packages/core`: Pure TypeScript domain logic & port interfaces. Depends ONLY on `@clipopo/shared`. No React, Electron, Node (`node:*`), or DOM APIs.
- `apps/desktop`: Electron (`main` / `preload` / `renderer` Vite+React / `shared` IPC contracts). `renderer` cannot import `@clipopo/core`, `electron`, `node:*`, or `main`.
- `apps/server`: Day 0 TypeScript backend placeholder (HTTP framework replacement required before adding business routes).

## Single Verification Gate

- Run `pnpm check` (`format:check` + `lint` + `typecheck` + `test`) before finishing any task.

## Hard Constraints

- Do not bypass `tsconfig`, ESLint boundary rules, or `pre-commit` hooks (`--no-verify` is forbidden).
- Keep infra changes (`chore:` / `refactor:`) separate from feature changes (`feat:`).
- When hitting a `PLACEHOLDER` `REPLACE TRIGGER`, replace the module as a whole instead of patching on top.
- Do not change `packages/shared` contracts, `docs/flows/`, or `docs/adr/` without proposing a plan first; record irreversible architecture decisions in `docs/adr/`.
- Do not read `process.env` directly outside dedicated config modules (`env.ts`).
- Keep modules small (ESLint enforces max 350 non-blank lines per source file); prefer clear names over redundant comments.
- If fixing the same failure fails twice, stop and `git reset` to the last green commit instead of piling workarounds.
- Record completed task changes under `Unreleased` in `docs/changelog.md`, and archive them into a numbered `Stage N` section when a milestone completes.
