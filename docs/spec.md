# clipopo MVP Spec (Aligned Architecture)

> Living specification for `clipopo` across `packages/*` and `apps/*`.

## 1. One-line Summary

Local-first + optional cloud-sync knowledge workbench covering web article clipping, video notes, and personal Markdown notes, powered by a cloud control plane (`apps/server`), shared core/cleaning packages (`packages/core`, `packages/clip-engine`), and pluggable execution runners (default local desktop runner + future cloud runner).

## 2. Core Entities & Fields

- **User**: `id`, `email`, `passwordHash` (`scrypt`, server-only), `createdAt`
- **Device**: `id` (`deviceId`), `userId`, `name`, `platform`, `lastSeenAt`, `createdAt`
- **Document**: `id` (UUID), `userId` (`ownerUserId` on desktop SQLite for local multi-account isolation; composite `(user_id, id)` primary key on server PostgreSQL), `kind` (`'article_clip' | 'note' | 'video_note'`), `title`, `contentMd` (Markdown with `blob://<sha256>` asset references), `tags[]`, `sourceUrl?`, `author?`, `publishedAt?`, `clipRule?`, `wordCount`, `assetHashes[]`, `syncPolicy` (`inherit | local_only | cloud_sync`), `syncStatus` (`local | pending_upload | synced | conflict | pending_cloud_revoke | deleted`), `version` (`baseVersion` + local `localRev` guard on desktop), `syncSeq` (cloud monotonic cursor), `createdAt`, `updatedAt`, `deletedAt?` (soft-delete tombstone)
- **Blob**: `userId`, `hash` (`sha256`), `byteSize`, `mimeType`, `storageKey`, `createdAt` (deduplicated per user via `(userId, hash)`)

## 3. Data Ingestion & Media Paths

- **Web Article Clipping (Two-Phase)**:
  1. Electron `persist:webclip` isolated partition captures denoised DOM (with system/direct proxy fallback, popup/download blocking, SSRF external-URL checks, and human-in-the-loop challenge support).
  2. Stateless clean via `POST /v1/clean` when `cloud_sync` and online (or embedded `@clipopo/clip-engine` for `local_only` / offline), returning `{ meta, markdown, usedImages[] }`.
  3. Desktop client downloads only content-referenced `usedImages[]` with `session.fetch` (preserving anti-hotlink cookies) into local CAS (`sha256`), rewrites asset links to `blob://<sha256>`, and writes local SQLite (+ optional one-way Obsidian MD mirror).
  4. For `cloud_sync`, `CoreSyncEngine` checks missing hashes (`POST /v1/blobs/check`), skips blobs larger than 25MB, uploads eligible missing blobs (`PUT /v1/blobs/:hash`), and pushes document deltas (`POST /v1/sync/push`).
- **Video Notes (ADR-0007 Hybrid Local Runner)**:
  - Unified dual-form pipeline supporting standalone `video_note` items (local video files + Bilibili/YouTube/Vimeo/future Douyin & Xiaohongshu) and embedded videos inside `article_clip` pages (article saved synchronously with `media://<id>` placeholders; decorative looping clips archived inline; content videos backfilled asynchronously per `mediaId` by a decoupled `VideoJobQueue`).
  - Source-decoupled acquisition: L1 extracts `iframe[src]` + parent `Referer` + `persist:webclip` Cookie/UA and delegates to bundled `yt-dlp` (with explicit `--ffmpeg-location`, `--js-runtimes`, `--ignore-config`, and 4-tier `ToolchainResolver`); L2 clean manifest sniffing (Phase 3) filters out incomplete DASH fragments; L3 MSE capture is manual opt-in only (no 1:1 screen recording); L4 falls back to metadata cards.
  - Three user-intent presets (`full_archive` default, `notes_only`, `lightweight`), three safety valves (`720p` H.264 default cap, `500MB` / `30 min` confirmation gate, `>= 3` multi-video page guard), reversible archive/release actions, and standard Markdown `[MM:SS](#t=<sec>)` timestamp links.
  - Local `clipopo-blob://` protocol supports HTTP `Range` (`206 Partial Content`) streaming playback; V1 keeps `> 25MB` video blobs local-only while syncing note Markdown, transcripts, covers, and keyframes (`<= 25MB`). Desktop SQLite `v3` (Phase 2) adds local-only `video_transcript_cache`.
- **Personal Notes**:
  - Direct Markdown editing in desktop client backed by local SQLite, optional cloud sync, and optional one-way MD mirror.

## 4. Implemented Capabilities & Non-Goals

- **Implemented Foundation & MVP Actions**:
  - Email/password register & login (rate-limited, HS256 JWT `alg`-verified, desktop token encrypted via Electron `safeStorage`) + device registration (`deviceId`).
  - Web article clipping with site JSON rules (hot-reloadable) + Readability fallback.
  - Anti-hotlink image archival into local CAS (`sha256`), deduplicated cloud blob sync (`sha256`-verified downloads), and cross-account local orphan Blob GC (delayed startup + manual UI trigger).
  - Lightweight `DesktopDocSummaryDto` list + SQLite `FTS5` (`trigram`) / `LIKE` full-text search + on-demand `getDoc` body loading, Markdown reading/editing, tag editing, and per-item `cloud_sync` <-> `local_only` policy switching.
  - Multi-device HTTP incremental sync (`/v1/sync/push` & `/v1/sync/pull`) orchestrated in `@clipopo/core` (`CoreSyncEngine`) with optimistic version locking, `localRev` in-flight edit protection, conflict copy preservation, idempotent `local_only` cloud revoke, and `401` session-expiry handling.
  - PostgreSQL-backed control plane (`apps/server`, Drizzle ORM, configurable CORS) and optional one-way Obsidian Markdown mirror (Scheme A+).
  - Video clipping Step 0 foundation: `ADR-0007`, `@clipopo/shared` video contracts/URL routing/timestamps/safety valves, and `@clipopo/core` `AsrPort` + pure transcript/summary/marker helpers.
- **Deferred / Next Phase**:
  - Desktop `LocalVideoRunner` execution (`apps/desktop` Phase 1–3: bundled `yt-dlp`/`ffmpeg`/`js-runtime`, `VideoJobQueue`, local file import, L1 embedded backfill, BYOK ASR/LLM, SQLite `v3` transcript cache, and L2 manifest sniffing), server S3/R2 multipart direct upload for `> 25MB` videos, cloud Blob GC, refresh-token rotation, RAG Q&A, PDF/DOCX export, P2P file transfer, L3 third-party runtime code plugins, and bidirectional external Obsidian `fs.watch` editing.

## 5. Privacy, Sync Policy & Compliance Boundaries

- **Sync Policy**: Per-type default + per-item override (`inherit | local_only | cloud_sync`). `local_only` items never upload raw DOM, Markdown, or blobs to cloud; switching `cloud_sync` -> `local_only` enters `pending_cloud_revoke` and idempotently revokes the cloud copy.
- **Cloud Storage Boundary**: Multi-tenant PostgreSQL (`user_id` isolation across all tables) stores metadata, Markdown, and sync cursor; S3/R2 (or local dev adapter behind `CloudBlobStoragePort`) stores deduplicated CAS images/screenshots (`<= 25MB`); raw HTML and raw `> 25MB` media remain local-only in V1. Exception (ADR-0008): when a logged-in user keeps opt-in failure diagnostics enabled and a `cloud_sync` remote clip task fails or silently degrades, deeply sanitized trace summaries (`<= 32KB`) and compressed crime-scene bundles (`<= 1.5MB` gzip) may be uploaded to `/v1/diagnostics/reports` (`clip_failure_reports` + `_diagnostics/` under strict 500MB/30-day/1000-report GC caps); `local_only`, personal `note`, and `local_file` imports are never uploaded.
- **Desktop Local Storage (Scheme A+)**: Local SQLite + streaming CAS (`sha256`) is the Source of Truth (`blob://<sha256>`), paired with an optional one-way auto-mirror writing human-readable `.md` + relative `assets/` for Obsidian/AI consumption, plus a bounded `<userData>/clip-traces/` flight recorder (`<= 25MB`, 50 records, 15 heavy bundles, 14-day TTL).
