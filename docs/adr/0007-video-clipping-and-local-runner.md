# 0007: Video Clipping, Local Video Runner, and Dual-Form Acquisition

- **Date**: 2026-12-22
- **Status**: Accepted
- **Partially superseded by [ADR-0011](./0011-cloud-control-plane-dual-runner-agent-and-mobile.md) and [ADR-0012](./0012-server-cleaning-and-workspace-boundaries.md)**. Desktop BYOK and automatic embedded video notes are legacy behavior. New jobs use server AI/ASR, with embedded video analysis only on request.

## Context

Extending `ADR-0002`, `ADR-0003`, and `ADR-0005` for video clipping exposes five design requirements across Windows and macOS:

1. **Dual content forms**: Users clip both standalone video links/local files (`Bilibili`, `YouTube`, `Vimeo`, local `.mp4/.mkv/.webm/.mov`, future `Douyin`/`Xiaohongshu`) and modern rich-media articles containing embedded videos (e.g., `openai.com` pages embedding multiple `player.vimeo.com` iframes alongside decorative looping `<video>` clips).
2. **Host/source decoupling**: Writing per-host-site scrapers does not scale, and generic browser sniffers catch incomplete DASH fragments (`range=`, `.m4s`, `v2/range/prot`) that cannot play or decode without manifest assembly.
3. **Storage & bandwidth protection**: Auto-downloading every embedded 4K video in a multi-video article exhausts disk and proxy bandwidth, while exposing low-level sniffer toggles overwhelms users.
4. **No second local backend**: Unlike `bilinote-ts`'s standalone local Fastify server, `clipopo` must run local media execution directly inside the Electron main process behind existing `@clipopo/core` ports.
5. **Cross-platform binary reliability**: Initial desktop releases bundle `yt-dlp`, `ffmpeg`, `ffprobe`, and a JS runtime across Windows and macOS while preserving a clean path for hot updates and later on-demand splitting.

## Decision

1. **No new workspace package yet**:
   - `@clipopo/shared` holds pure cross-platform video contracts (`VideoClipSettings`, `VideoSafetyValves`, `ToolchainStatus`, transcript schemas), `classifyClipUrl`, timestamp helpers, and `evaluateVideoAutoArchive`.
   - `@clipopo/core` holds `AsrPort`, extended `ToolchainResolverPort` (`probeTool` + `'js-runtime'`), and pure transcript formatting / chunked summarization / screenshot marker helpers (`packages/core/src/video/`).
   - `apps/desktop/src/main/video/` implements the concrete `LocalVideoRunner` (process execution, `yt-dlp`/`ffmpeg`, local SQLite transcript cache, BYOK OpenAI/Whisper adapters).

2. **Dual-form unified pipeline**:
   - Standalone video URLs and local video imports create `kind: 'video_note'` documents.
   - Embedded videos inside `article_clip` pages save the article synchronously within 1–3s using existing `media://<id>` placeholders. Decorative looping clips (`autoplay + muted + loop + !controls` or `< 15s`) are archived inline as media assets without entering the video pipeline. Content videos are dispatched per `mediaId` to a dedicated background `VideoJobQueue` (decoupled from article `ClipQueueService`) so a single video failure never blocks or fails the article. Embedded notes/transcripts live inside collapsible `<details>` blocks (or can be split out) rather than flattening thousands of words inline.

3. **Source-decoupled 4-tier acquisition**:
   - **L1 (Primary, automatic)**: Extract `iframe[src]` (preserving auth hashes such as `?h=...`) + parent `Referer` + `persist:webclip` Cookie/UA and delegate to `yt-dlp`, decoupling host pages from video providers (YouTube, Vimeo, Bilibili, Wistia, Loom, etc.).
   - **L2 (Phase 3, automatic scout)**: Clean network manifest sniffing (`.m3u8`, `.mpd`, complete non-range `.mp4` only; explicitly filter out `range=` / `.m4s` / `v2/range/prot` fragments), still downloaded/merged by local `yt-dlp`/`ffmpeg`.
   - **L3 (Explicit opt-in only)**: Never auto-trigger MSE cache capture; drop 1:1 screen recording from the fallback chain.
   - **L4 (Automatic fallback)**: Gracefully fall back to a metadata card (`poster + title + sourceUrl`) with manual local video attachment.

4. **User-intent presets, safety valves, and reversible archive state**:
   - Expose three presets instead of low-level sniffer switches: `full_archive` (default: source video in local CAS + notes/keyframes), `notes_only` (transcript/ASR + keyframes, discard temp source video), and `lightweight` (metadata + cover + existing subtitles).
   - Safety valves: quality cap (`720p` default, H.264/AVC preferred), single-video auto-archive cap (`500MB` / `30 min` → `needs_confirm`), and multi-video page guard (`>= 3` content videos → metadata/subtitles auto, source download requires per-card or batch confirmation).
   - Reversible card actions: upgrade `metadata_only` → `archived`, or release a local source video blob (`blobHash = null`, reclaimed by existing local Blob GC) while preserving cover, keyframes, transcript, and source URL.

5. **Storage, sync, and timestamp invariants (zero PostgreSQL migration)**:
   - Reuse existing `documents` (`kind: 'video_note'`, `contentMd`, `mediaManifest`, `assetHashes`), `clipopo-blob://` HTTP `206` streaming, and `> 25MB` cloud upload skip.
   - Extend `MediaAssetSchema` with backward-compatible optional fields (`durationSec`, `role`, `archiveState`) and `CAPTURE_DOM_ATTRS` with `mediaDuration` / `mediaDecorative`.
   - Desktop SQLite `v3` (Phase 2) adds a local-only `video_transcript_cache` table keyed by audio `sha256` or platform video key.
   - Use standard Markdown relative anchor links `[MM:SS](#t=<sec>)` for local player seek, remote `?t=` deep links (Vimeo `#t=<sec>s`), and clean Obsidian mirror compatibility.

6. **Cross-platform (Windows + macOS) bundled binary hooks & BYOK**:
   - Bundle binaries initially under `resources/bin/<platform>-<arch>/` (outside `asar`) with 4-tier `ToolchainResolver` precedence: `override` (settings/`env.ts`) > `user_data` (`<userData>/bin/`, hot-override / future L2 download) > `bundled` > `path`.
   - Include a `js-runtime` (`deno` / `qjs` / Node 20+) alongside `yt-dlp`, `ffmpeg`, and `ffprobe`. Always pass explicit `--ffmpeg-location`, `--js-runtimes`, `--ignore-config`, `--proxy`, and `--encoding utf-8` with `PYTHONUTF8=1`, `windowsHide: true`, and `taskId`-based temp filenames; kill the full process tree on cancel (`taskkill /T /F` on Windows; `detached: true` + `kill(-pid)` on macOS); check `chmod 755` on macOS before execution.
   - Phase 2 uses BYOK OpenAI-compatible LLM and Whisper-compatible ASR (keys encrypted via Electron `safeStorage`); zero-key mode degrades to offline structured timeline notes.

## Consequences

- Reuses the existing document model, CAS streaming, Blob GC, and sync skip logic with zero PostgreSQL schema migrations.
- Decoupling `VideoJobQueue` from `ClipQueueService` keeps article clipping responsive while large videos process in the background.
- Bundling external binaries increases initial desktop installer size until L2 on-demand splitting is introduced; macOS distribution requires Developer ID signing + Hardened Runtime for all bundled executables.
- Phase 1–2 focuses on local files and L1 `yt-dlp` (plus Bilibili cookie subtitles); L2 manifest sniffing and Douyin/Xiaohongshu video capture land in Phase 3; cloud video sync / multipart upload remains deferred.
