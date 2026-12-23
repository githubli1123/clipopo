# 0008: Unified Clip Flight Recorder & Privacy-Preserving Cloud Failure Collection

- **Date**: 2026-12-23
- **Status**: Accepted

## Context

Web article clipping and remote video clipping depend heavily on volatile third-party sites (anti-hotlink headers, DOM layout changes, login walls, DASH audio/video muxing, subtitles, and BYOK AI pipelines). Previously:

- `clip-debug-dumper.ts` was disabled in packaged builds (`app.isPackaged === true`), wrote uncompressed multi-megabyte HTML and Retina PNG screenshots, and skipped dumping whenever `capturer.capture()` failed mid-flight.
- `VideoJobQueue` kept execution traces only in memory (evicted immediately on completion) with no persistent per-job diagnostic record.
- There was no privacy-preserving mechanism to collect real-world failure or silent degradation cases on the cloud server for rule tuning and regression testing without risking local or VPS disk exhaustion.

## Decision

1. **Unified Local Flight Recorder (`<userData>/clip-traces/`)**:
   - Every article clip and video job writes a compact, deeply sanitized `trace.json` (~6–12 KB) recording step-by-step timings, URL redirects, media archive failure reasons, and outcome (`ok | degraded | failed | canceled`).
   - Heavy crime-scene artifacts (`captured.html.gz` gzipped after stripping large inline `data:` media and `<input>` values, capped at 2 MB raw UTF-8; `page.jpg` resized to width `<= 1280px` JPEG quality 70) are written **only** for `failed`, `degraded`, or explicit `CLIPOPO_DEBUG_DUMP_CLIP=1` runs.
   - Interactive login/challenge windows are never screenshotted; mid-capture failure rescue captures only hidden capture windows.
   - Local storage is strictly bounded by a ring buffer: **25 MB total cap**, **50 trace records max**, **15 heavy bundles max**, and **14-day TTL**.

2. **Privacy-Preserving Cloud Failure Collection (`/v1/diagnostics`)**:
   - Only eligible failures/degradations (`outcome: 'failed' | 'degraded'`) from authenticated users whose task effective sync policy is `cloud_sync` and whose user toggle (`diagnosticsUploadEnabled`, default `true`) is enabled are uploaded asynchronously in the background.
   - `local_only` tasks, personal `note` documents, `local_file` video imports, and user-canceled tasks are strictly forbidden from cloud upload at both client and shared schema layers.
   - All URLs (`sanitizeDiagnosticUrl`) and HTML (`sanitizeDiagnosticHtml`) are scrubbed before disk write and before cloud upload; cookies, authorization headers, and BYOK API keys are never included.

3. **Cloud Storage Separation & Hard VPS Disk Caps**:
   - PostgreSQL `clip_failure_reports` stores searchable metadata and bounded `trace_summary` (`<= 32 KB`) only.
   - Optional compressed crime-scene bundles (`<= 1.5 MB` gzip bytes) are stored content-addressed via `CloudBlobStoragePort` under `_diagnostics/<sha256-prefix>/<sha256>.bundle.gz` (compatible with both local Docker volume and S3/R2, deduplicated across retries/users, isolated from `${userId}/...` CAS blobs).
   - Authenticated per-user rate limiting (20 req/hr), 24-hour `(userId, fingerprint)` folding (`occurrence_count += 1` without duplicating rows/blobs), and periodic/on-write server GC enforce configurable caps (default **30 days**, **1000 reports**, **500 MB** total `_diagnostics/` blob storage).
   - Admin read/download routes (`GET /v1/diagnostics/reports`, `/:id`, `/:id/bundle`) require JWT auth plus email membership in `DIAGNOSTICS_ADMIN_EMAILS`, paired with `pnpm diagnostics:pull` (`scripts/pull-failure-cases.mjs`) to pull bundles into gitignored `.failure-cases/`.

## Consequences

- Both desktop (Win/Mac) and single-VPS cloud deployments have strict, mathematically bounded disk usage (`<= 25 MB` local, `<= 500 MB` cloud default).
- Silent degradations (e.g., missing anti-hotlink images, L4 video fallback, missing audio track, empty transcript, LLM fallback) become immediately inspectable locally and automatically aggregated in the cloud for rapid `SiteSpec` / adapter fixes and unit test conversion.
- Revisit if cloud volume grows to require object lifecycle policies on S3/R2 directly or a dedicated web triage UI beyond `pnpm diagnostics:pull`.
