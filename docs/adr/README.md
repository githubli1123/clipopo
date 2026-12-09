# Architecture Decision Records (`docs/adr/`)

Record only irreversible or cross-cutting architecture decisions here (not routine feature details).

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
