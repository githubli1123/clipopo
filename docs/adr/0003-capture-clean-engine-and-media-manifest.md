# 0003: Clean-Room Capture Engine, 4-Stage Clip Pipeline, and MediaManifest Contracts

- **Date**: 2026-12-15
- **Status**: Accepted
- **Amended by [ADR-0005](./0005-unified-site-spec-and-media-model.md) and [ADR-0012](./0012-server-cleaning-and-workspace-boundaries.md)**. Use the shared site catalog, pre-clean media slots and the single `media[]` output on the server. The old `usedImages[]` field has been retired.

## Context

Extending `ADR-0002` for modern rich-media blogs (code blocks with line numbers, KaTeX/MathJax math, callouts, footnotes, `<video>`, whitelisted embeds, and future mobile WebView / browser extension capture) exposed three architectural limitations in the initial clipping pipeline:

1. **Tightly coupled capture script**: `apps/desktop/src/main/clip/capture-script.ts` stripped `<video>`/`<iframe>` elements blindly, lacked computed-style hidden element detection, `img.currentSrc` / dimension freezing, and Shadow DOM flattening, and could not be reused or unit-tested independently of Electron.
2. **Rigid two-branch cleaning**: `packages/clip-engine` switched rigidly between CSS selector rules and generic fallback without rule-matched standardization, TS site adapters, nesting depth protection, or automatic fallback when a site rule breaks.
3. **Image-only media contracts**: `CleanRequest` / `CleanResult` only modeled `{ url, html }` and `usedImages[]`, leaving no structured contract for `video`, `embed`, `audio`, or future `live_photo` assets under Scheme A+.

## Decision

1. **Clean-Room `@clipopo/capture-engine` Package**: Create `packages/capture-engine` depending ONLY on `@clipopo/shared` (zero `electron`, `node:*`, `linkedom`, or `defuddle` runtime dependencies). Provide profile-configurable (`desktop` / `mobile` / `extension`) lazy scrolling and DOM snapshot collection scripts written from scratch using standard browser DOM APIs (explicit clean-room separation from AGPL-licensed SingleFile).
2. **4-Stage `@clipopo/clip-engine` DOM Pipeline (No Custom Tree IR)**:
   - **Preprocess**: Consume capture-engine DOM markers (`data-clipopo-hidden`, `data-clipopo-src`, `data-clipopo-w/h`) and lazy image attributes.
   - **Extract & Standardize**: 3-tier extraction chain (`override JSON rules` -> `built-in TS SiteAdapter` / `builtin rules` -> `generic extractor`) backed by a `StandardizerEngine` interface (wrapping MIT-licensed `defuddle/node`), so even rule-matched pages benefit from code/math/callout/footnote standardization via `contentSelector`, with automatic fallback to generic extraction on selector/content failure.
   - **Media Pass & Nesting Depth Guard**: Clamp excessive `<blockquote>` / list nesting (max depth 4), filter tracking pixels, keep normalized `<img src="https://...">`, and map `<video>`, `<audio>`, and whitelisted video `<iframe>` (YouTube/Bilibili/Vimeo) to `<img src="media://<id>">` placeholders backed by structured `MediaAsset[]`.
   - **Markdown Render**: Serialize the standardized DOM directly to Markdown via `StandardizerEngine.toMarkdown` (no redundant custom tree IR in storage/cleaning; native mobile flat-list rendering flattens parsed Markdown at render time).
3. **Backward-Compatible `CaptureSnapshot` & `MediaAsset` (`mediaManifest`) Contracts**: Extend `packages/shared/src/clip.ts` with optional `captureProfile`, `metaHints`, and `mediaHints` on `CleanRequestSchema`, and optional `media` (`MediaAsset[]`) + `diagnostics` on `CleanResultSchema` while keeping `usedImages[]` populated. Images keep `![alt](blob://<sha256>)` in `contentMd`; rich media references `![title](media://<id>)` resolve against `mediaManifest`.

## Consequences

- `packages/capture-engine` is portable across Electron desktop, future mobile WebViews, browser extensions, and Playwright runners without pulling in Node/DOM parser dependencies.
- `packages/clip-engine` reuses `defuddle`'s MIT-licensed HTML standardization and Turndown serialization behind `StandardizerEngine`, eliminating duplicate AST normalization code while remaining swappable.
- Existing SQLite/PostgreSQL schemas and `ClipService` mocks remain 100% compatible until Phase 2 lands `media_manifest` persistence and `DocumentCanvas` media card rendering.
