# clipopo Engineering Rules

## Architecture

Read [ADR-0011](docs/adr/0011-cloud-control-plane-dual-runner-agent-and-mobile.md) and [ADR-0012](docs/adr/0012-server-cleaning-and-workspace-boundaries.md) for binding decisions. [Product behavior](docs/spec.md), [flows](docs/flows/README.md) and the [migration plan](docs/proposals/code-structure-migration.md) identify what is live and what remains to be built.

- **All new article jobs are cleaned by `apps/server`.** Runners capture the page, fetch assets and run media tools. The server applies site rules, reconciles media and generates Markdown through `clipDocument`. The same boundary applies to previews and recapture. Never branch on sync settings or fall back to local cleaning on this path.
- The server owns jobs, leases, verified checkpoints, committed documents, folders and threads. PostgreSQL assigns write order by user-scoped `syncSeq`. Desktop SQLite is the target read cache and Markdown Mirror is a one-way export. Never upload legacy private items implicitly.
- The server owns provider credentials, AI/ASR calls and credit settlement. Article clipping and archival alone do not authorize embedded video analysis. Use the user's instruction and media ID. Capture tools cannot write to the library, export or pay. Keep bulk proposals separate from confirmed commands.
- **Legacy exception through the desktop cutover in Phase 1.5**. Only `apps/desktop/src/main/clip/article-reparse.ts` may import `clipDocument` for the current desktop path. Remove this import, the desktop package dependency and the ESLint exception together at cutover. Do not add new callers of `cleanArticleWithPolicy`.

## Workspace Map

Allowed direct workspace imports, in addition to each layer's own source. Planned hosts have rules now and acquire code with their first implementation. Keep this table, `eslint.config.mjs` and `scripts/workspace-boundaries.test.mjs` aligned.

| Layer                           | Allowed workspace imports                                            | Responsibility                                                                                              |
| ------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `packages/shared`               | None                                                                 | Pure cross-platform contracts, schemas and media URI helpers                                                |
| `packages/core`                 | shared                                                               | Pure TypeScript domain logic and ports, no DOM or AI SDK                                                    |
| `packages/site-specs`           | shared                                                               | Declarative site catalog, matchers and override merging                                                     |
| `packages/capture-engine`       | shared, site-specs                                                   | Browser scripts, lazy scrolling, DOM snapshots, media hints and state extractors                            |
| `packages/clip-engine`          | shared, site-specs                                                   | DOM cleaning with linkedom and defuddle, media manifest and Markdown                                        |
| `packages/agent-core` (planned) | shared                                                               | Portable orchestration, tool contracts and AI SDK adapter                                                   |
| `apps/server`                   | shared, core, site-specs, clip-engine, agent-core                    | Hono, Drizzle/PostgreSQL, cloud storage, clean pipeline, scheduling and AI gateway                          |
| `apps/cloud-runner` (planned)   | shared, core, capture-engine, agent-core                             | Public browser sessions and media processing                                                                |
| `apps/mobile` (planned)         | shared                                                               | Native sharing, job status and reading                                                                      |
| `apps/desktop/src/main`         | desktop shared, shared, core, site-specs, capture-engine, agent-core | Electron, browser and media tools, cache and export. Only the legacy exception above can import clip-engine |
| `apps/desktop/src/shared`       | shared                                                               | Desktop-specific IPC payloads and channels                                                                  |
| `apps/desktop/src/preload`      | desktop shared, shared                                               | Restricted Electron bridge                                                                                  |
| `apps/desktop/src/renderer`     | desktop shared, shared                                               | Vite + React, no Electron, main process or Node access                                                      |

Do not import application internals across hosts. Keep shared packages independent of Electron, Node built-ins and UI frameworks. Define new cross-host payloads in `packages/shared` and desktop IPC in `apps/desktop/src/shared`. Update the corresponding sequence and test the consuming boundary when a handoff changes.

## Implementation discipline

- Validate untrusted input at the boundary that accepts it. Pass typed values internally. Keep authorization, ownership, network isolation and lease checks where their decisions take effect.
- Give each operation one owner. Reuse existing code and contracts. Add an abstraction only for a concrete caller.
- Preserve the real failure and its stage. Handle errors where recovery is defined or return the existing typed error. Do not swallow failures, fabricate success, add speculative retries or silently switch execution hosts.
- Remove obsolete branches with their last caller. Do not introduce compatibility modes, placeholder services or duplicate state machines for a hypothetical future release.

## Desktop UI and UX

- Read [Clipopo 桌面端全局视觉规范](docs/visual-spec.md), [桌面端视觉改造路线图](docs/ui-roadmap.md), [桌面端视觉与交互设计禁忌](docs/ui-anti-patterns.md), and [桌面端前端实施与交接指南](docs/ui-implementation.md) before changing desktop UI. Use the paired light/dark specimens for the workbench, editor, settings, popovers and built-in browser controls. Treat the specimens as design targets, not authorization to add unrelated product features.
- Reuse semantic tokens and existing UI components. Keep shared styles in the renderer foundations and component-specific styles in CSS Modules. Avoid new hard-coded UI colors, ad hoc spacing and duplicate component states. Document new roles with both theme values and contrast checks.
- Use Phosphor React icons and the shared Radix-backed menus. Reserve blue selection borders for the chosen theme or capture preset. Use neutral keyboard focus indicators, fill the corresponding panel icon while open, and keep settings geometry stable across sections. Use list metadata for sidebar previews and keep menu visibility independent of hover.
- Support light, dark and system preferences from first paint. Keep native controls, loading, empty, error and overlay states consistent. Preserve original media and external page colors. Test normal text at ≥ 4.5:1 and essential controls and focus indicators at ≥ 3:1.
- Keep hover, selection, keyboard focus and pressed states distinct without layout shifts. Give icon-only actions accessible names, support keyboard operation and reduced motion, restore focus after dismissal, and preserve drafts, scroll position, selection and playback across appearance changes.
- For affected UI, verify both themes, system changes, keyboard navigation, compact windows and zoom against the [acceptance checklist](docs/visual-spec.md#交付验收). Record what was exercised and any remaining visual or platform checks, and update [docs/ui-roadmap.md](docs/ui-roadmap.md) progress and handoff notes alongside `docs/changelog.md`. Keep the verification gate below.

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
