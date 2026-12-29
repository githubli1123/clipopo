# 0010: Multimodal Desktop Agent Runtime, Session-Based Capture Triage, and Personal Knowledge Workspace

- **Date**: 2026-12-29
- **Status**: Superseded by [ADR-0011](./0011-cloud-control-plane-dual-runner-agent-and-mobile.md)

> [!NOTE]
> Superseded on 2026-12-29 following the product pivot from a local-first/BYOK desktop clipper to a server-authoritative, dual-runner (`DesktopRunner` + `CloudRunner`), credit-metered multimodal AI, and React Native mobile + desktop architecture. See [ADR-0011](./0011-cloud-control-plane-dual-runner-agent-and-mobile.md) and [docs/proposals/cloud-agent-mobile-roadmap.md](../proposals/cloud-agent-mobile-roadmap.md).

## Context

Extending `ADR-0003`, `ADR-0005`, `ADR-0007`, and `ADR-0008` from a deterministic clipper into a multimodal, agent-assisted personal knowledge workspace exposes four structural bottlenecks in the current codebase:

1. **Pre-enqueue static routing blindness on hybrid social platforms**: `CaptureModal` synchronously splits pasted URLs via `classifyClipUrl()` (`packages/shared/src/video-routing.ts`) before any HTTP redirect or page inspection occurs. On hybrid platforms where image/Live-Photo posts and standalone video posts share identical URL patterns (e.g., Xiaohongshu `xhslink.com/o/...` and `/explore/<id>?xsec_token=...`, Douyin image/video shares, X posts with video), standalone video notes are misrouted into `article_clip` (archiving only a static poster image) with no lossless mechanism to hand off extracted streams to `VideoJobQueue`.
2. **Closed one-shot capture pipeline**: `electron-capturer.ts` exposes a monolithic `capture(url) -> Promise<CapturedPage>` call that immediately destroys its hidden `BrowserWindow` in `finally`. When a page requires clicking "Expand / Read More", switching tabs, inspecting asynchronous JSON responses for video manifests, or validating candidate CSS selectors against `clip-engine`, the browser session is already gone — and reloading a URL risks invalidating single-use tokens such as Xiaohongshu `xsec_token`.
3. **Text-only, single-turn LLM adapter**: `OpenAiCompatibleLlmAdapter` (`apps/desktop/src/main/video/openai-llm.ts`) sends plain `[system, user]` strings only, lacking multimodal image blocks, multi-step tool-calling loops, structured schema recovery, and streaming tool-progress events needed across capture orchestration, library organization, and Q&A.
4. **Flat storage without folders, revision protection, or chunked retrieval**: `@clipopo/shared`, local SQLite (`migrations.ts`), PostgreSQL (`apps/server/src/db/schema.ts`), and `MdMirrorService` (`md-mirror.ts`) model only flat `kind` + `tags`. Supporting AI auto-filing, safe content tidying, and personalized Q&A requires hierarchical folders synchronized across cloud and Markdown mirrors, immutable original-capture snapshots before AI rewrites, and section-level retrieval without forcing extra Embedding API keys or heavy local ML runtimes.

## Decision

1. **Isolated Lightweight TS Agent Runtime (`apps/desktop/src/main/agent/`)**:
   - Adopt `Vercel AI SDK` (`ai` + `@ai-sdk/openai-compatible`, verified against workspace `zod@^4.6.7` Standard Schema support and `typescript@^6.0.3`) strictly inside `apps/desktop/src/main/agent/`.
   - Preserve monorepo boundaries (`ADR-0001`): `@clipopo/shared` and `@clipopo/core` remain strictly pure with zero AI SDK, Electron, Node, or DOM imports.
   - AI acts strictly as a bounded-step orchestrator over deterministic internal engines (`maxSteps <= 6` for capture triage/rescue; bounded tool steps for organization and Q&A). During web clipping, the model never re-transcribes full article Markdown from scratch; deterministic `capture-engine` + `clip-engine` remain the content generators.

2. **Single Multimodal Primary LLM Slot (`llm` + `asr`)**:
   - Keep AI provider settings intentionally minimal: upgrade the existing primary `llm` BYOK slot (`AiProvidersPublicDto.llm`) to a unified multimodal + tool-calling model serving capture visual inspection, document organization/tidying, and library Q&A, paired with the existing `asr` slot (`paraformer-v2` / Whisper).
   - Do not fragment user settings into mandatory separate vision, reasoning, and embedding model slots. If a user configures a text-only primary LLM that rejects image inputs, capture agents automatically degrade to DOM-skeleton-only mode.

3. **Session-Based Capture Controller (`CapturePageSession`) & Two-Tier Triage**:
   - Refactor `electron-capturer.ts` around a stateful `CapturePageSession` lifecycle (`openAndSettle` → `inspectScene` → `interact` → `dryRunClean` → `handoffToVideo` / `commitArticle` → `dispose`), keeping the hidden `BrowserWindow`, `persist:webclip` cookies, single-use URL tokens, sniffed clean media manifests, and a bounded in-memory `application/json` CDP response ring buffer (`<= 2 MB` per window, discarded on close) alive across triage and rescue.
   - **Tier 0 (0-Token deterministic fast-path)**: Static known-video URL rules (`classifyClipUrl`), single-hop `redirect: 'manual'` `302 Location` inspection (e.g., `xhslink.com` `?type=video` vs `type=normal` without consuming page tokens), and post-settle `SiteSpec` state extractors (e.g., Xiaohongshu `window.__INITIAL_STATE__` `note.type`) route immediately with zero LLM latency or token cost.
   - **Tier 1 (On-demand Multimodal Capture Agent)**: Triggered only when content form is ambiguous or deterministic cleaning degrades (empty shell, collapsed truncation, missing main container, blob-only player). The agent receives a scaled JPEG (`<= 1280px`) plus a clean-room `~3 KB` numbered DOM statistics skeleton (`packages/capture-engine/src/dom-skeleton.ts`) and invokes bounded atomic tools (`inspect_scene`, `interact_page`, `search_network_json`, `preview_clean`, `handoff_to_video`, `commit_article`).
   - **Lossless Cross-Pipeline Handoff**: When Tier 0 or Tier 1 classifies a page as a standalone video note, the session emits a `PreCapturedVideoHandoff` payload (extracted direct stream/manifest URL, `Referer`/cookies, poster, title, author, description) directly into `VideoJobQueue` so `LocalVideoRunner` downloads/transcribes without reopening the page or re-burning `xsec_token`.
   - **Strict Compliance Boundary**: Capture agents must never attempt to click through, solve, or bypass CAPTCHAs, Turnstile, login walls, or paywalls; upon detecting any access gate, the session surfaces the built-in browser tab via `BrowserTabService` for human completion.

4. **Physically Isolated `local_learned_site_specs` with Cloud-Version-Bound Hot Rescue**:
   - Persist AI-verified declarative rules (CSS selectors and safe non-gate expand/dismiss click selectors only — never executable JavaScript) in a dedicated local SQLite table (`local_learned_site_specs`), strictly separated from cloud-synced authoritative `cached_site_specs`.
   - **Precedence & auto-yield invariant**:
     - Official built-in / cloud domain-specific `SiteSpec` (non-`generic`) is authoritative by default.
     - When cloud specs only match `generic`, an active `local_learned_site_specs` rule executes directly at 0 Token.
     - When a site redesign breaks an existing cloud domain-specific rule and the Capture Agent discovers a working rescue rule, the local record stores `learnedAgainstCloudVersion` (matching the current cloud revision/ETag). That local rescue rule overrides **only** the broken cloud version and automatically yields back to cloud authority as soon as an updated cloud `SiteSpec` version arrives.
   - **Sanitized Cloud Candidate Pool**: When `diagnosticsUploadEnabled` and effective `cloud_sync` allow, upload sanitized candidate rules (`domain`, declarative selectors, structural verification metrics; zero cookies, tokens, or raw HTML) asynchronously to `/v1/clip/site-spec-candidates` for maintainer review and promotion into the authoritative global catalog.

5. **Path-Based Multi-Level Folders (`folderPath`) Across Sync & Markdown Mirror**:
   - Extend `documents` in `@clipopo/shared`, desktop SQLite, and server PostgreSQL with an optional normalized `folderPath: string | null` (POSIX-style `SegmentA/SegmentB`, max depth 3, `null` = unfiled). Lightweight local folder metadata supports empty folders and batch prefix renames.
   - Piggyback folder changes onto the existing `documents` `syncSeq` / `baseVersion` optimistic-concurrency sync protocol instead of introducing a separate parent-pointer tree sync protocol, avoiding cross-device cycle and orphan-node conflicts while keeping older clients backward-compatible.
   - When `MdMirrorService` is enabled, map `folderPath` directly to physical subdirectories `<targetDir>/<folderPath>/<slug>-<shortId>/index.md`, record `folder` in YAML frontmatter, and relocate/prune old mirror folders idempotently whenever a document moves.

6. **Graduated Organizer Autonomy & Immutable Original-Capture Snapshot**:
   - **Metadata auto-filing**: New clips may auto-match existing `folderPath` and `tags` in the background (user-toggleable). Creating new folders or batch-reorganizing historical unfiled documents always presents a preview confirmation list before committing.
   - **Content tidying safety**: Before AI modifies a single document's `contentMd` (restructuring, de-noising, formatting), freeze an immutable `original_capture` snapshot in a local SQLite `document_revisions` table, exposing one-click diff/restore in the reader. Multi-document synthesis always creates a new `kind: 'note'` document citing source `[Title](doc://<id>)` links rather than mutating source clips.

7. **Zero-Extra-Model Agentic FTS5 Chunk Retrieval (Local Knowledge Q&A)**:
   - Add local SQLite `document_chunks` and `document_chunks_fts` (`fts5` with `trigram` tokenizer) populated by a heading-aware Markdown splitter (`400–800` chars per chunk, prefixed with `folderPath / title / headingPath` context) synchronized on document mutations.
   - The Q&A Agent uses the single primary LLM to run multi-step query expansion, folder/tag/kind/date filtering, chunk retrieval, and targeted section deep-reading — requiring zero external Embedding API keys and zero bundled local ONNX models — while emitting clickable `[Title](doc://<docId>?chunk=<n>)` citations. Keep the internal retrieval port extensible for optional hybrid vector plug-ins later.

8. **Restrained Right-Panel Co-Pilot Drawer (`文档信息` / `AI 助手`)**:
   - Reuse the existing resizable `RightOutlinePanel` slot with a compact mode switch between document inspector and AI assistant, strictly honoring `docs/visual-spec.md` and `docs/ui-anti-patterns.md` (Phosphor React icons, `tokens.css` grayscale elevation, neutral focus rings, `>= 4.5:1` text contrast, zero gradients/glassmorphism/layout shift).
   - Support active-document co-reading/tidying and library-wide Q&A; clicking any `doc://` citation navigates the center reading canvas (honoring `guardEditExit` unsaved-edit protection) without disrupting chat history or scroll state.

## Consequences

- **Unified architecture, bounded complexity**: One lightweight TypeScript agent runtime powers capture rescue, library organization, and personalized Q&A without Python/Playwright packaging bloat or leaking SDK dependencies into `@clipopo/core`.
- **Zero-Token fast-path preserved**: Normal websites and unambiguously identifiable hybrid links (such as Xiaohongshu `xhslink.com` and `/explore/` notes) stay fast and free; multimodal tokens are spent only on genuine edge cases or user-initiated organization/Q&A.
- **Additive schema evolution**: Stage 1 requires only local SQLite `v4` (`local_learned_site_specs`) plus an optional server candidate endpoint; Stage 2 introduces a single nullable `folderPath` column across `@clipopo/shared` and PostgreSQL alongside local `v5` `document_revisions`; Stage 3 adds local-only `v6` `document_chunks` + `document_chunks_fts`.
- **Revisit triggers**: Re-evaluate optional hybrid semantic embeddings if typical user libraries exceed 10,000+ long documents where multi-pass FTS5 query expansion hits recall limits, or if server-side cloud capture runners (`docs/proposals/mobile-cloud-capture.md`) later need shared agentic rescue logic.
