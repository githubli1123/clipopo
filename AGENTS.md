# clipopo Engineering Rules

## Workspace Map

- `packages/shared`: Pure contracts, error codes, constants. Zero internal or runtime platform dependencies.
- `packages/core`: Pure TypeScript domain logic & port interfaces. Depends ONLY on `@clipopo/shared`. No React, Electron, Node (`node:*`), or DOM APIs.
- `apps/desktop`: Electron (`main` / `preload` / `renderer` Vite+React). `renderer` cannot import `@clipopo/core`, `electron`, `node:*`, or `main`.
- `apps/server`: TypeScript backend placeholder.

## Single Verification Gate

- Run `pnpm check` (`format:check` + `lint` + `typecheck` + `test`) before finishing any task.

## Hard Constraints

- Do not bypass `tsconfig`, ESLint boundary rules, or `pre-commit` hooks (`--no-verify` is forbidden).
- Do not change `packages/shared` contracts or `docs/flows/` without proposing a plan first.
- Do not read `process.env` directly outside dedicated config modules (`env.ts`).
- Keep modules small (ESLint enforces max 350 non-blank lines per source file); prefer clear names over redundant comments.
- If fixing the same failure fails twice, stop and `git reset` to the last green commit instead of piling workarounds.
