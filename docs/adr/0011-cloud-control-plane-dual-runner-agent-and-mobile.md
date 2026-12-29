# 0011: Server-Authoritative Control Plane, Dual-Runner Execution, Shared Agent Core, and Mobile App

- **Date**: 2026-12-29
- **Status**: Accepted
- **Supersedes**: [ADR-0010](./0010-multimodal-agent-runtime-and-knowledge-workspace.md)
- **Execution boundary**: [ADR-0012](./0012-server-cleaning-and-workspace-boundaries.md). Both runners capture pages. The server alone cleans article HTML, including previews and recaptures.
- **Multi-device scheduling & writes**: [ADR-0013](./0013-multi-device-scheduling-and-cloud-authoritative-writes.md). Defines ordered desktop priority (`#1 → #2 → Cloud`), single-device pinning, cascade-first gate handling, `25 MiB` cloud/local asset separation, and partial metadata vs. `baseVersion`-guarded body writes.

## Context

Product validation and a 95-point architecture review shifted Clipopo's primary deliverable from a local-first, BYOK desktop clipper to a multi-device clipping and knowledge platform whose first shippable loop is **mobile share → cloud/desktop runner execution → reading across mobile and desktop**, targeting eight core real-world sources (Douyin, Xiaohongshu, Bilibili — each spanning image/video/Live Photo — plus YouTube, WeChat Official Accounts, Zhihu, V2EX, and Linux.do).

This pivot exposes five cross-cutting architectural requirements that supersede `ADR-0010`:

1. **Server-authoritative control plane**: Maintaining a parallel "local-only privacy mode" and unauthenticated local document store duplicates sync state machines and prevents mobile-first users without a desktop installation from clipping independently.
2. **Dual-runner parity (`DesktopRunner` + `CloudRunner`)**: Mobile submissions must execute even when the user's computer is offline, while still preferring an online desktop runner (free residential IP, existing logins, local human-in-the-loop browser) and resuming across machines if a laptop sleeps mid-job.
3. **Platform-hosted AI & ASR without client-side secrets**: Removing BYOK and hardcoded desktop provider keys requires server-side model routing (`Flash` and `Pro` multimodal tiers) and step-level credit settlement without distributing third-party credentials to client apps.
4. **Pre-clean media protection and reconciliation**: In `packages/clip-engine/src/clip.ts`, `defuddle` standardization currently runs _before_ `extractAndNormalizeMedia()`, allowing Readability-style cleaners to silently drop `<video>`, player `<iframe>`, or custom media containers (e.g., `openai.com` product posts) without reconciliation.
5. **Cross-runner AI orchestration with strict write safety**: Capture exploration must run identically on desktop and cloud runners using orthogonal low-level inspection primitives without risking prompt injection, silent body corruption, or unconfirmed bulk mutations.

## Decision

1. **Server-Authoritative Control Plane & Removal of Local-Only Mode**:
   - All client entry points require login. Remove the "local-only privacy mode" and unauthenticated desktop workspace; `apps/server` + PostgreSQL is the sole authority for documents, folders, jobs, and chat threads.
   - Desktop retains local SQLite as an offline-tolerant read cache plus optional local Markdown Mirror export (`MdMirrorService`, exporting Markdown with relative asset packages).
   - Sync conflicts use **Last-Write-Wins (LWW)**. Deleted documents enter a **30-day soft-delete recycle bin** before unreferenced blob GC. Attachments larger than `25 MiB` sync notes and cover images while recording origin pointers. Media downloads serve authenticated short-lived COS presigned URLs while preserving the local disk blob storage adapter. Pre-release unowned local desktop documents require no migration path.

2. **Unified Dual-Runner Execution (`DesktopRunner` + `CloudRunner`) & Job Lease Queue**:
   - Define a shared runner execution contract implemented by `apps/desktop` (`DesktopRunner`, Electron `BrowserWindow`) and a new standalone process `apps/cloud-runner` (Playwright Chromium, co-located in Docker Compose initially with per-task isolated browser contexts and resource/network isolation).
   - `apps/server` + PostgreSQL owns a unified `clip_jobs` queue with per-user fair scheduling and separate pools for article vs. video jobs. Duplicate concurrent submissions coalesce; re-bookmarking an already collected URL prompts user confirmation.
   - Online desktop clients maintain lightweight presence heartbeats. Mobile-submitted jobs prefer an online `DesktopRunner` (or an explicit target) and fall back to `CloudRunner` when offline or timed out; desktop-initiated clips default to local execution with explicit transfer-to-cloud support.
   - Execution uses renewable leases and per-step checkpoints: if a desktop sleeps and its lease expires, expensive completed checkpoints (verified HTML snapshot, ASR transcript, AI summary) persist on the server while another runner resumes remaining steps (partial video downloads re-fetch instead of uploading fragments). Temporary runner artifacts delete immediately on success and after a short TTL on failure.
   - `CloudRunner` egress supports both direct server IP and static residential IP proxies, configured centrally on `apps/server` per site and job type so runners stay proxy-vendor agnostic.

3. **Split Execution & Server-Side Platform AI/ASR Gateway (No BYOK)**:
   - Remove BYOK configuration and all hardcoded provider keys from desktop source code (`bailian-defaults.ts`). Clients hold zero third-party LLM/ASR credentials.
   - Adopt **split cross-machine execution**: Runners perform browser capture, media fetching, and `ffmpeg` audio/keyframe extraction, uploading lightweight checkpoints; `apps/server` executes all `Flash` / `Pro` multimodal LLM (text + image minimum) and ASR calls.
   - Meter usage via unified credits (beta launches free with a small per-account trial pack): reserve credits before execution, settle per succeeded step, deduplicate retried steps, and show real-time cost with user abort. Expired or over-quota accounts retain read and export access while pausing new cloud processing.

4. **Public-Only Cloud Capture in v1 & Deferred Remote-Auth Workflows**:
   - v1 `CloudRunner` processes public pages only — **cloud cookie/login hosting is deferred** to a later iteration.
   - v1 **defers** mobile-controlled 5-minute isolated cloud browser sessions (noVNC/WebRTC). When `CloudRunner` hits an anti-bot challenge or login/paywall gate, the job pauses as `waiting_human` and notifies the user: an online desktop client can take over in its built-in browser; otherwise the system saves a restricted stub (title + source URL) for later desktop or future browser-extension capture.

5. **Pre-Clean Media Anchoring, Reconciliation & Staged Video Semantics**:
   - Refactor `packages/capture-engine` and `packages/clip-engine` so media scanning precedes `defuddle`: scan `<video>`, whitelisted `<iframe>`, and known player containers into a pre-clean media manifest and replace them in-place with protected semantic slot anchors (`<figure data-clipopo-slot="mN">`) before running `defuddle`; after cleaning, reconcile surviving slots against the pre-clean manifest, explicitly flag missing items, and render unplayable sources as in-place source cards with retry actions.
   - Hybrid URLs (Xiaohongshu, Douyin, Bilibili) enter as one unified task and classify after page settle. Mixed article+video pages produce one primary document with inline video slots shown immediately while video media/notes backfill asynchronously; Xiaohongshu Live Photos preserve original order and inline playback.
   - **Staged video intelligence**: v1 saves embedded page videos as standard inline video slots (filtering obvious decorative background clips) with manual per-card or AI-triggered transcription/classification; automatic 3-tier semantic classification (`demo_clip` / `knowledge_video` / `decorative`) and full video-understanding models are deferred to Phase 4. Standalone video links produce timeline notes, subtitles, and source attribution; silent product demos use the multimodal vision model with clickable frame/timestamp jumps; videos exceeding `120 min` require explicit confirmation before clipping. Re-capturing updates the document while retaining 1 previous version snapshot for one-click rollback.

6. **Shared `packages/agent-core` with Orthogonal Primitives & Prompt-Injection Isolation**:
   - Introduce a pure TypeScript package `packages/agent-core` encapsulating `Vercel AI SDK` (`ai`) behind an internal adapter (verified against workspace `zod@^4.6.7` and `typescript@^6.0.3`), shared across `DesktopRunner`, `CloudRunner`, and `apps/server` while keeping `@clipopo/shared` and `@clipopo/core` free of SDK dependencies.
   - Capture AI triggers **only on explicit user request** or when a clip includes custom natural-language instructions (e.g., "only extract the demo videos"), bounded by `6` steps plus time and credit limits.
   - Expose **orthogonal tool primitives** so the agent is not boxed in by rigid wrappers: read-only inspection probes (`get_dom_outline`, `inspect_element`, `capture_region_screenshot`, `query_network_candidates`) paired with deterministic verification and commit tools (`probe_media_url`, `register_media_slot`, `interact_element`, `preview_clean`, `finalize_clip`). Page content is strictly untrusted data; capture tools hold zero library-write, export, or payment capabilities.
   - Verified site-fix discoveries enter a maintainer-reviewed public rule pipeline; locally learned overrides apply temporarily only against the specific official rule version that failed and yield automatically when cloud rules update.

7. **Proposal–Command–Commit Separation & No AI Body Editing in v1**:
   - AI does **not** directly overwrite document `contentMd` in v1. Summaries remain in chat with a user-triggered "Save as note" action.
   - Low-risk single-item filing may auto-assign existing `folderPath` and `tags` only after the server transaction commits and returns confirmation.
   - Bulk organization or folder creation never mutates documents directly: the agent emits a persisted `ActionProposal` rendered as a directory-grouped preview allowing per-item exclusion, partial-failure retry, and batch undo.

8. **Path-Based Multi-Level Folders (`folderPath`, Max 3 Levels)**:
   - Add normalized `folderPath: string | null` (max 3 POSIX segments, rejecting traversal and Windows reserved filenames) alongside `tags` on `documents` across `@clipopo/shared`, PostgreSQL, desktop SQLite cache, and desktop `MdMirrorService` physical subdirectories.

9. **Server-Hosted Agentic FTS Knowledge Q&A**:
   - Run Q&A and Organizer agents on `apps/server` over heading-aware chunked FTS indexes so desktop and mobile share identical search scope (explicitly informing mobile users of cloud-visible scope) and optional synced chat sessions.
   - Default Q&A scope is the active document, expandable to folder or full library. Responses must cite verified chunks or explicitly state insufficient evidence and list the searched scope.

10. **Mobile Client (`apps/mobile`, React Native + Expo Dev Build)**:
    - Create `apps/mobile` using React Native + Expo Development Build (CNG) targeting Android phones and iPad simultaneously, requiring network connectivity.
    - Prioritize native Android `ACTION_SEND` and iOS Share Extension with reliable local queue recording and instant return to the source app, multi-link candidate selection from share text, push notifications on completion/attention, folder/tag/search/delete management, and a `react-native-webview` read-only HTML/CSS reader supporting tables, code blocks, math, Live Photos, and inline video cards.

## Consequences

- **Cleaner multi-device consistency**: Eliminating local-only mode and BYOK removes dual-authority sync bugs, keeps third-party AI keys off client devices, and unifies billing and Q&A across mobile and desktop.
- **Higher server & runner operational footprint**: Introducing `apps/cloud-runner` (Playwright Chromium + static residential IP egress) and server-side AI/ASR proxying increases VPS memory/bandwidth requirements and requires strict per-user fairness, container isolation, and P95 latency monitoring.
- **Disciplined v1 scope**: Deferring cloud cookie hosting, mobile noVNC verification windows, AI body rewriting, semantic 3-tier video auto-classification, and full video-understanding models keeps Phase 1–3 shippable while preserving clean extension hooks for Phase 4.
- **Revisit triggers**: Re-evaluate moving `apps/cloud-runner` onto dedicated worker hosts when P95 queue wait or VPS memory pressure rises, or adding optional semantic vector indexes when multi-pass FTS recall degrades on large libraries.
