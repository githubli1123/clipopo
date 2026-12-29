# 0013: Multi-Device Runner Priority, Cascade Gate Handling, and Cloud-Authoritative Writes

- **Date**: 2026-12-29
- **Status**: Accepted
- **Extends**: [ADR-0011](./0011-cloud-control-plane-dual-runner-agent-and-mobile.md), [ADR-0012](./0012-server-cleaning-and-workspace-boundaries.md)

## Context

[ADR-0011](./0011-cloud-control-plane-dual-runner-agent-and-mobile.md) and [ADR-0012](./0012-server-cleaning-and-workspace-boundaries.md) established the server-authoritative control plane and server-only HTML cleaning, but assumed each user had at most one online desktop runner. In real single-user multi-device setups (e.g., an always-on Primary desktop, a secondary Backup computer, a reading-only lightweight laptop, plus an Android phone and iPad logged into the same account), five gaps emerge:

1. **Unordered multi-computer job theft**: Polling race conditions allow a secondary laptop to steal jobs meant for the user's primary desktop, or assign heavy browser/`ffmpeg` work to a reading-only computer.
2. **Gate handling across ranked machines**: Entering `waiting_human` or popping verification windows on multiple online computers breaks the one-runner-at-a-time execution model when a lower-ranked desktop could still pass.
3. **Cross-device `404` on local `> 25 MiB` media & imperfect captures**: Marking a `> 25 MiB` file cached only on Computer A as cloud-local breaks playback on Computer B and mobile; partial media failures during capture or relay need clear visibility for targeted re-parse.
4. **Concurrent metadata vs. body writes**: Whole-document blind LWW overwrites let an open desktop editor clobber folder moves, tags, or media backfills made on mobile—or let a stale reconnecting editor silently overwrite newer cloud body text.
5. **Device lifecycle, Markdown Mirror collisions, and table naming drift**: Revoking an old computer must immediately invalidate its auth and release active job leases; pointing two computers' Markdown Mirrors at the same third-party sync folder causes file collisions; and docs conflicted on `devices` vs. `runner_devices` table names.

## Decision

1. **Ordered Multi-Computer Runner Cascade & Single-Device Pinning (`devices` + `clip_jobs`)**:
   - Extend the existing PostgreSQL `devices` table (do not split a separate `runner_devices` table) with user-editable `name`, `runner_enabled` (default `true` for desktop platforms, `false` for mobile; reading-only computers can turn it off), and `runner_order` (`1` = Primary → `2` = Backup → ..., auto-appended on first desktop login and reorderable by the user).
   - Unify server queue tables as `devices`, `clip_jobs`, `clip_job_checkpoints` (primary key `(job_id, step_key)`), and `site_egress_policies`, built upfront in Phase 1.3.
   - Support four explicit dispatch modes on `SubmitClipJob` (`targetRunner` + optional owned `targetDeviceId`):
     - `auto`: ordered online desktops (`#1 → #2 → ...`) then `CloudRunner`;
     - `desktop` (no `targetDeviceId`): ordered desktops (`#1 → #2 → ...`), queuing when all are offline and never falling back to `CloudRunner`;
     - `desktop` + `targetDeviceId`: strictly pinned to that single desktop (default for local desktop-initiated clips or explicit primary-only pinning) unless explicitly transferred by the user;
     - `cloud`: `CloudRunner` directly.
   - Offline desktops (expired `last_seen_at` heartbeat) are skipped in `0ms`. When multiple ranked desktops are online, a short claim grace window (`15s`) protects higher-ranked online desktops from polling-race theft. Any device whose lease expires or fails on a job is recorded on that job (`failed_device_ids`) so subsequent claims immediately cascade to the next eligible runner without retry loops.
   - Queue fairness, cloud concurrency quotas, and credit deduplication (`(jobId, checkpointStepKey)`) are scoped to `userId` (never multiplied by device count); per-host browser/media concurrency is bounded locally per desktop.

2. **One-Runner-at-a-Time Cascade Before Quiet `waiting_human`**:
   - A job executes on **one runner at a time**. On unpinned `auto` or `desktop` jobs, if `#1` fails, times out, or hits an unauthenticated login/anti-bot gate, the job cascades automatically down `runner_order` (e.g., `#2` may hold a valid session and succeed).
   - A job enters `waiting_human` **only** when no remaining eligible runner in the cascade can pass a login/CAPTCHA/paywall gate (e.g., all desktops are offline and `CloudRunner` hits a gate, all eligible desktops hit the gate, or a pinned `targetDeviceId` hits a gate).
   - `waiting_human` surfaces a quiet pending status/notification and **never** auto-opens browser windows across online computers. When the user explicitly clicks "Take over" on a chosen computer, the server issues a bounded human-verification lease pinned to that `deviceId`; if abandoned past expiry, the job reverts to `waiting_human`.

3. **Degraded Capture Visibility & `25 MiB` Cloud-vs-Device Media Separation**:
   - When surviving article content is extracted but some media slots are missing (`mediaReconciliation`) or protected assets fail (`401/403` during relay), the server commits the surviving document with explicit degraded status (`archiveState: 'failed'` / missing slot metadata) so clients alert the user and offer one-click re-parse targeting their Primary desktop or Cloud (via `overwriteDocId`).
   - Server `mediaManifest` marks a blob cloud-available only when `<= 25 MiB` and stored in the user's cloud `blobs` table. Media `> 25 MiB` stays `remote_only` in cloud `mediaManifest` (syncing `posterBlobHash` and `sourceUrl` origin pointer) while any desktop caching the full file locally maps its local CAS hash in local SQLite—preventing `404` blob errors on other computers and mobile devices until future full large-media COS hosting.

4. **Cloud-Authoritative Writes: Partial Metadata/Media LWW + `baseVersion`-Guarded Body Edits**:
   - `apps/server` is the sole write authority; offline desktop SQLite is a read-only cache (no silent offline batch-push overwriting newer cloud state). Every committed write allocates a monotonic per-user `syncSeq`.
   - Metadata updates (`folderPath`, `tags`), per-`mediaId` media backfills, and explicit restores are partial mutations that commit in `syncSeq` order without touching `contentMd`.
   - Body (`contentMd`) saves carry `baseVersion`: matching `baseVersion` commits immediately; if cloud `version` advanced concurrently on another device (or while reconnecting an open editor draft), the server rejects silent stale overwrite and returns the authoritative cloud document. The client pulls cloud truth first and lets the user choose to overwrite (automatically storing 1 previous body snapshot on the document for one-click rollback, shared with `overwriteDocId` recapture) or save their draft as a new note—avoiding both silent cloud data loss and automatic conflict-copy list spam.
   - Soft-deleted documents (`deleted_at IS NOT NULL`) reject ordinary edits and late media backfills (`DOCUMENT_DELETED`); only explicit restore within 30 days clears `deleted_at`. Recapturing an existing bookmark (`overwriteDocId`) preserves existing `folderPath` and `tags` while saving 1 previous body snapshot.

5. **Device Lifecycle & Local-Only Markdown Mirror Isolation**:
   - Users can rename or remove/revoke devices. Revoking a `deviceId` immediately invalidates its auth access, releases any active `clip_jobs` lease it holds so the next eligible runner takes over immediately, and compacts remaining `runner_order`.
   - `Markdown Mirror` is an optional per-device local one-way export (disabled by default on secondary computers; path configuration never syncs across devices) and must not point multiple computers at the same third-party cloud-synced folder.

## Consequences

- **Zero Phase 2 schema rework**: Building `devices` priority/revocation, `clip_jobs` pinning/cascade/recapture fields, and partial vs. guarded-body mutations in Phase 1.3 allows Phase 1.4 (`CloudRunner`), Phase 1.5 (desktop cutover), and Phase 2.1 (`DesktopRunner`) to attach cleanly without destructive migrations.
- **Predictable multi-computer UX**: Primary desktops receive work deterministically without polling races, reading-only laptops stay quiet, other devices never hit `404` on `> 25 MiB` local videos, and cloud body text cannot be silently clobbered by stale drafts.
- **Revisit triggers**: Revisit the `25 MiB` cloud/local split once full large-media COS storage and bandwidth metering are enabled; tune the `15s` online primary claim window from real heartbeat telemetry.
