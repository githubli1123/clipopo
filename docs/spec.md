# clipopo MVP Spec (Aligned Architecture)

> Living specification for `clipopo` across `packages/*` and `apps/*`.

## 1. One-line Summary

Local-first + optional cloud-sync knowledge workbench covering web article clipping, video notes, and personal Markdown notes, powered by a cloud control plane (`apps/server`) and pluggable execution runners (default local desktop runner + future cloud runner).

## 2. Core Entities & Fields

- **User**: `id`, `email`, `passwordHash` (`scrypt`, server-only), `createdAt`
- **Device**: `id` (`deviceId`), `userId`, `name`, `platform`, `lastSeenAt`, `createdAt`
- **Document**: `id` (UUID), `userId`, `kind` (`'article_clip' | 'note' | 'video_note'`), `title`, `contentMd` (Markdown with `blob://<sha256>` asset references), `tags[]`, `sourceUrl?`, `author?`, `publishedAt?`, `clipRule?`, `wordCount`, `assetHashes[]`, `syncPolicy` (`inherit | local_only | cloud_sync`), `syncStatus` (`local | pending_upload | synced | conflict | pending_cloud_revoke | deleted`), `version`, `syncSeq` (cloud monotonic cursor), `createdAt`, `updatedAt`, `deletedAt?` (soft-delete tombstone)
- **Blob**: `userId`, `hash` (`sha256`), `byteSize`, `mimeType`, `storageKey`, `createdAt` (deduplicated per user via `(userId, hash)`)

## 3. Data Ingestion Paths

- **Web Article Clipping (Two-Phase)**:
  1. Electron `persist:webclip` isolated partition captures denoised DOM (with proxy fallback and human-in-the-loop challenge support).
  2. Stateless clean via `POST /v1/clean` when `cloud_sync` and online (or embedded `@clipopo/clip-engine` for `local_only` / offline), returning `{ meta, markdown, usedImages[] }`.
  3. Desktop client downloads only正文-referenced `usedImages[]` with `session.fetch` (preserving anti-hotlink cookies) into local CAS (`sha256`), rewrites asset links to `blob://<sha256>`, and writes local SQLite (+ optional one-way Obsidian MD mirror).
  4. For `cloud_sync`, background sync checks missing hashes (`POST /v1/blobs/check`), uploads missing blobs (`PUT /v1/blobs/:hash`), and pushes document delta (`POST /v1/sync/push`).
- **Video Notes (Future Phase)**:
  - Hybrid Runner architecture: local desktop runner handles media capture, subtitle extraction, and `ffmpeg` frame/audio extraction by default; optional `apps/cloud-runner` implements the same runner contract in the cloud. Cloud manages LLM orchestration with `LlmPort` and `ToolchainResolverPort` abstractions.
- **Personal Notes**:
  - Direct Markdown editing in desktop client backed by local SQLite, optional cloud sync, and optional one-way MD mirror.

## 4. MVP Closed-Loop Actions & Non-Goals

- **MVP Actions (M1–M4)**:
  - Email/password register & login + device registration (`deviceId`).
  - Web article clipping with site JSON rules (hot-reloadable) + Readability fallback.
  - Anti-hotlink image archival into local CAS (`sha256`) and deduplicated cloud blob sync.
  - Read/edit Markdown, tag editing, wide reading mode, and per-item `cloud_sync` ↔ `local_only` policy switching.
  - Multi-device HTTP incremental sync (`/v1/sync/push` & `/v1/sync/pull`) with optimistic version locking, conflict copy preservation, and `local_only` cloud revoke.
  - Optional one-way Obsidian Markdown mirror (Scheme A+).
- **Non-Goals (Deferred)**:
  - Video note pipeline, RAG Q&A, PDF/DOCX export, P2P file transfer, L3 third-party runtime code plugins, and bidirectional external Obsidian `fs.watch` editing.

## 5. Privacy, Sync Policy & Compliance Boundaries

- **Sync Policy**: Per-type default + per-item override (`inherit | local_only | cloud_sync`). `local_only` items never upload raw DOM, Markdown, or blobs to cloud; switching `cloud_sync` → `local_only` enters `pending_cloud_revoke` and revokes the cloud copy.
- **Cloud Storage Boundary**: Multi-tenant PostgreSQL (`user_id` isolation across all tables) stores metadata, Markdown, and sync cursor; S3/R2 (or local dev adapter behind `CloudBlobStoragePort`) stores deduplicated CAS images/screenshots; raw HTML and raw `mp4`/`mp3` remain local-only.
- **Desktop Local Storage (Scheme A+)**: Local SQLite + streaming CAS (`sha256`) is the Source of Truth (`blob://<sha256>`), paired with an optional one-way auto-mirror writing human-readable `.md` + relative `assets/` for Obsidian/AI consumption.
