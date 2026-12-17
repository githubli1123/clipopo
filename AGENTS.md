# clipopo Engineering Rules

## Workspace Map

- `packages/shared`: Pure cross-platform contracts (`ResultEnvelope`, `AppException`/`throwAppError`, error codes, health, auth, document, clip, site-spec, sync, blob, redact). Zero internal or runtime platform dependencies.
- `packages/site-specs`: Declarative `SiteSpec` built-in site catalog, default gate patterns, URL/host matchers, and ID-keyed override merging. Depends ONLY on `@clipopo/shared`; forbidden in `core`, `desktop-preload`, and `desktop-renderer`.
- `packages/capture-engine`: Clean-room browser snapshot & lazy-scroll script builder (`desktop` / `mobile` / `extension` profiles, hidden-element annotation, `currentSrc`/dimension freezing, open Shadow DOM flattening, `<video>` & whitelisted `<iframe>` preservation, ID-keyed state extractor registry). Depends on `@clipopo/shared` and `@clipopo/site-specs`.
- `packages/clip-engine`: 4-stage DOM cleaner & Markdown renderer (`linkedom` + `defuddle` + `SiteSpec`-driven DOM hooks + media manifest extraction). Depends on `@clipopo/shared` and `@clipopo/site-specs`; importable only by `apps/server` and `apps/desktop/src/main`.
- `packages/core`: Pure TypeScript domain logic (`CoreSyncEngine`) & port interfaces. Depends ONLY on `@clipopo/shared`. No React, Electron, Node (`node:*`), or DOM APIs.
- `apps/desktop`: Electron (`main` / `preload` / `renderer` Vite+React / `shared` IPC contracts). `renderer` cannot import `@clipopo/core`, `@clipopo/clip-engine`, `electron`, `node:*`, or `main`.
- `apps/server`: Hono + Drizzle/PostgreSQL backend (`DATABASE_URL` required) + `CloudBlobStoragePort` (local disk or S3/R2), providing `/v1/auth`, `/v1/clean`, `/v1/clip/site-specs`, `/v1/blobs`, `/v1/sync`, and configurable CORS.

## Single Verification Gate

- Run `pnpm check` (`format:check` + `lint` + `typecheck` + `test`) before finishing any task (`@clipopo/server` integration tests require PostgreSQL via `TEST_DATABASE_URL`, defaulting to `clipopo_test`).

## Hard Constraints

- Do not bypass `tsconfig`, ESLint boundary rules, or `pre-commit` hooks (`--no-verify` is forbidden).
- Keep infra changes (`chore:` / `refactor:`) separate from feature changes (`feat:`).
- When hitting a `PLACEHOLDER` `REPLACE TRIGGER`, replace the module as a whole instead of patching on top.
- Do not change `packages/shared` contracts, `docs/flows/`, or `docs/adr/` without proposing a plan first; record irreversible architecture decisions in `docs/adr/`.
- Do not read `process.env` directly outside dedicated config modules (`env.ts`).
- Keep modules small (ESLint enforces max 350 non-blank lines per source file); prefer clear names over redundant comments.
- If fixing the same failure fails twice, stop and `git reset` to the last green commit instead of piling workarounds.
- Record completed task changes under `Unreleased` in `docs/changelog.md`, and archive them into a numbered `Stage N` section when a milestone completes.
