# Architecture Decision Records (`docs/adr/`)

Record only irreversible or cross-cutting architecture decisions here (not routine feature details).

## Current architecture

[ADR-0011](./0011-cloud-control-plane-dual-runner-agent-and-mobile.md) defines the server-authoritative product, [ADR-0012](./0012-server-cleaning-and-workspace-boundaries.md) sets the server-only cleaning boundary, and [ADR-0013](./0013-multi-device-scheduling-and-cloud-authoritative-writes.md) defines multi-device runner priority, cascade gate handling, and cloud-authoritative partial vs. guarded-body writes. Earlier records retain the reasons for legacy behavior. The [product spec](../spec.md) and [migration plan](../proposals/code-structure-migration.md) distinguish the target from the running desktop.

## When to Add an ADR

- Adding or replacing a core runtime technology (e.g., HTTP framework, SQLite driver, Auth provider)
- Changing monorepo package boundaries or cross-platform data/sync invariants
- Splitting out a new deployable `apps/*` service or client shell

## Minimal Template

```markdown
# NNNN: <Short Decision Title>

- **Date**: YYYY-MM-DD
- **Status**: Accepted | Superseded

## Context

<What forced the decision>

## Decision

<What we chose and the key boundaries>

## Consequences

<Tradeoffs and what triggers revisiting it>
```
