# 0001: Day 0 Monorepo Boundaries, Desktop IPC Scoping, and Server Placeholders

- **Date**: 2026-12-09
- **Status**: Accepted
- **Amended by [ADR-0012](./0012-server-cleaning-and-workspace-boundaries.md)**. Use the per-host import list in AGENTS.md in place of decision 3's generic app list.

## Context

`clipopo` starts with a local-first + optional cloud-sync Electron desktop client and a TypeScript backend, with mobile and browser extension planned for later phases. Without strict module isolation and explicit placeholder lifecycle rules, cross-platform contracts leak desktop-only details and AI agents tend to patch onto temporary scaffolds.

## Decision

1. **Cross-platform `packages/shared`**: Contains only platform-agnostic contracts (`ResultEnvelope<T>`, `AppError`, `SystemHealth`, `SyncPolicy`, `BlobIngestSource`, `sanitizeLogFields`) with zero runtime platform dependencies.
2. **Desktop-internal `apps/desktop/src/shared`**: Holds Electron-only IPC contracts (`IPC_CHANNELS`, `ClipopoDesktopBridge`, `ClientErrorReportSchema`, `Ack`), shared across `main`, `preload`, and `renderer` while staying isolated from `packages/shared` and `@clipopo/core`.
3. **Scalable `apps/*` Isolation**: `eslint-plugin-boundaries` isolates `desktop-*` layers and enforces per-app isolation (`apps/<appName>/src/**` can only import itself, `@clipopo/core`, and `@clipopo/shared`). Future services (`worker`, `mobile`, `extension`) inherit this boundary automatically.
4. **Explicit `PLACEHOLDER` Replace Triggers**: Temporary Day 0 files (such as `apps/server/src/http.ts` and `apps/server/src/index.ts`) carry `REPLACE TRIGGER` headers requiring whole-module replacement before adding business routes.

## Consequences

- `packages/shared` stays pure across all future clients and servers.
- Adding a second backend service later requires extracting shared server middleware into a `packages/server-kit` package, without refactoring desktop or core.
- Infrastructure changes (`chore:` / `refactor:`) must remain separate commits from product features (`feat:`).
