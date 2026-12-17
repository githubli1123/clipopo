# 0005: Unified Declarative SiteSpec, Layered Imperative Hooks, and Unified Media Model

- **Date**: 2026-12-17
- **Status**: Accepted

## Context

Following `ADR-0003` and rapid site support expansion (`xiaohongshu`, `weixin`, `zhihu`, etc.), site-specific knowledge and media handling drifted into four overlapping locations:

1. **Fragmented and drifting site rules**: Site hosts, readiness/login/challenge gate selectors, content selectors, and noise-removal selectors were defined separately in `packages/capture-engine/src/sites.ts`, `packages/clip-engine/src/builtin-rules.ts`, `packages/clip-engine/src/adapters/*.ts`, `packages/clip-engine/src/pipeline/blocked-guard.ts`, and `apps/desktop/src/main/clip/capture-gates.ts`, causing selector drift and incomplete hot-reload coverage.
2. **Rigid rule/adapter precedence & inline branching**: JSON overrides (`GET /v1/clip/rules`) only covered clean selectors and could shadow `SiteAdapter` selectors instead of merging; browser state extraction used `if (extractorId !== 'xiaohongshu')` branching.
3. **Dual-track media output & scattered constants**: `CleanResult` emitted both legacy `usedImages[]` and `media[]`, dead `rewriteMediaRefs` coexisted with custom rewriting in `md-mirror.ts`, and limits/MIME helpers (`25MB`, `blob://`/`media://` parsing) were duplicated across packages.

## Decision

1. **Declarative `SiteSpec` as Single Source of Truth + Full Hot-Reload**:
   - Define `SiteSpecSchema`, `SiteSpecOverrideSchema`, `SiteSpecsResponseSchema`, and `ScrollPresetSchema` in `packages/shared/src/site-spec.ts`.
   - Create a zero-runtime-dependency package `packages/site-specs` (`@clipopo/site-specs`, depending ONLY on `@clipopo/shared`) to hold the built-in site catalog, default gate constants, URL/host matchers, and ID-keyed override merging (`append` deduplicated union by default, optional `replace` mode).
   - Import `@clipopo/site-specs` only in `capture-engine`, `clip-engine`, `apps/desktop/src/main`, and `apps/server` (strictly forbidden in `shared`, `core`, `desktop-preload`, and `desktop-renderer`).
   - Upgrade server hot-reload from `/v1/clip/rules` to `GET /v1/clip/site-specs` (Phase 2, retiring `/v1/clip/rules` without keeping dual-track endpoints) so capture gates, challenge/login patterns, and clean selectors can all be hot-patched via server JSON overrides.

2. **Runtime-Isolated Imperative Hooks**:
   - Keep browser-side state extractors (e.g., `window.__INITIAL_STATE__`) in an ID-keyed registry in `packages/capture-engine`, referenced by `SiteSpec.capture.stateExtractorId`.
   - Keep Node/`linkedom` DOM normalization hooks (`preprocess` / `extractMetadata`) in `packages/clip-engine` adapters keyed by `SiteSpec.clean.adapterId ?? spec.id`, without duplicating URL matchers or declarative selectors.

3. **Unified Media Model & URI Semantics**:
   - Standardize explicit URI responsibilities: `clipopo-blob://<hash>` as Electron runtime transport protocol; `blob://<hash>` as self-contained inline single-file references in Markdown (plain clipped images and user-pasted note images); `media://<id>` + `mediaManifest[]` for composite/rich media (`live_photo`, `video`, `audio`, `embed`).
   - Retire `CleanResult.usedImages[]` dual-track output in favor of `media: MediaAsset[]`, derive `assetHashes[]` from `contentMd` + `mediaManifest` via one shared helper, and consolidate shared media URI parsing, `MAX_CLOUD_BLOB_BYTES`, and MIME inference.

4. **Phased Rollout**:
   - **Phase 1**: Record `ADR-0005`, add `SiteSpec` contracts to `@clipopo/shared`, build `@clipopo/site-specs`, and enforce ESLint boundaries without altering existing runtime paths.
   - **Phase 2**: Cut over `capture-engine`, `clip-engine`, `server` (`/v1/clip/site-specs`), and `desktop` to `@clipopo/site-specs`, removing duplicated built-in rule lists and inline gate hardcoding.
   - **Phase 3**: Remove `CleanResult.usedImages[]`, unify shared media URI/MIME/`MAX_CLOUD_BLOB_BYTES` helpers, and delete dead media code.

## Consequences

- Adding or hot-patching a standard site requires updating only declarative `SiteSpec` entries/overrides, while sites needing custom browser/DOM logic register clean runtime hooks by ID.
- Separating `@clipopo/site-specs` from `@clipopo/shared` keeps stable cross-platform IPC/sync contracts decoupled from high-churn site selectors and avoids exposing site scraping specs to the renderer bundle.
- Retiring `/v1/clip/rules` and `CleanResult.usedImages[]` directly in Phases 2–3 eliminates long-term dual-track compatibility debt across desktop and server.
