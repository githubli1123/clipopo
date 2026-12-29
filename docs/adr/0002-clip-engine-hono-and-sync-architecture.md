# 0002: Shared Clip Engine, Hono Control Plane, Hybrid Runners, and Scheme A+ Sync

- **Date**: 2026-12-09
- **Status**: Accepted
- **Partially superseded by [ADR-0011](./0011-cloud-control-plane-dual-runner-agent-and-mobile.md) and [ADR-0012](./0012-server-cleaning-and-workspace-boundaries.md)**. Local-only cleaning, SQLite authority and conflict copies describe the legacy desktop. New jobs use server-side cleaning and server commit order.

## Context

Moving from Day 0 scaffolding to the article-clipping and multi-device sync MVP requires resolving four architectural boundaries:

1. Deterministic DOM cleaning (`linkedom` + `@mozilla/readability` + site rules) is needed both by the cloud cleaning service (`apps/server`) and locally by `apps/desktop` for `local_only` / offline clipping, while `packages/core` must remain strictly free of DOM/HTML parsing dependencies.
2. `apps/server` must replace its Day 0 `node:http` placeholder (`http.ts` / `index.ts`) with a formal HTTP framework and multi-tenant SaaS persistence (`PostgreSQL` + object storage).
3. Video/media capture should default to user-owned local execution to minimize server bandwidth and compute costs while keeping a cloud-hosted runner path compatible.
4. Desktop local persistence must balance cross-device sync reliability with user data transparency (Obsidian/AI readability).

## Decision

1. **Standalone `@clipopo/clip-engine` Package**: Create `packages/clip-engine` depending only on `@clipopo/shared`. Enforce via `eslint-plugin-boundaries` that only `apps/server` and `apps/desktop/src/main` (plus `clip-engine` itself) can import it, keeping `packages/core` and `apps/desktop/src/renderer` isolated.
2. **Hono Control Plane + Multi-Tenant PostgreSQL + `CloudBlobStoragePort`**: Replace `apps/server` Day 0 HTTP files with `Hono` (`@hono/node-server`), backed by PostgreSQL (Drizzle ORM, `user_id` scoped across all tables) and a `CloudBlobStoragePort` supporting local disk in development and S3/R2 in production.
3. **Control Plane + Pluggable Runners + L1 Capability Ports**: Keep `apps/server` focused on auth, stateless DOM cleaning, task orchestration, metadata DB, and CAS blob sync. Define L1 capability ports in `packages/core` (`LlmPort`, `CleanPort`, `SyncPort`, `ToolchainResolverPort`) so local desktop execution and future `apps/cloud-runner` (or future BYOK/offline purchase mode) share the same domain contracts without L3 arbitrary third-party code plugins.
4. **Scheme A+ Desktop Storage & Markdown Source Format**: Store document content as Markdown with `blob://<sha256>` asset references in local SQLite + local CAS (`sha256`) as the Source of Truth, and provide an optional one-way auto-mirror that exports readable `.md` + relative `assets/` to a user-chosen folder.
5. **Two-Phase Clipping & Pure HTTP Incremental Sync**: Clean DOM first to discover `usedImages[]`, then download only referenced anti-hotlink images into CAS on the client. Sync over HTTP (`/v1/sync/push`, `/v1/sync/pull?cursor=...`) with optimistic `version` checks, conflict copy preservation (`SyncStatus.conflict`), and `pending_cloud_revoke` when switching to `local_only`.

## Consequences

- `apps/server` and `apps/desktop` share exact cleaning behavior and rules without duplicating code or polluting `packages/core`.
- Client bandwidth for anti-hotlink images drops by downloading only images surviving content extraction, and cloud blob storage deduplicates per user by `sha256`.
- Local-only privacy guarantees hold strictly because `local_only` items clean locally and never touch cloud APIs.
- Deferring CRDTs, P2P DB sync, and bidirectional `fs.watch` Obsidian editing keeps the MVP sync engine deterministic and testable.
