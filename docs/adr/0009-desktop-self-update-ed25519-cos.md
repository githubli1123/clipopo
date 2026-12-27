# 0009: Desktop Silent Self-Update with Offline Ed25519 Signing and Private Tencent COS

- **Date**: 2026-12-27
- **Status**: Accepted

## Context

Desktop builds are distributed as packaged `.zip` archives (`Clipopo-darwin-arm64.zip`, `Clipopo-darwin-x64.zip`, `Clipopo-win32-x64.zip`) without commercial Apple Developer ID or Windows Authenticode certificates. Users want a zero-interruption update experience: background silent download and verification, showing only a prominent `更新 vX.Y.Z` pill button in the header bar once the update is fully ready to apply.

At the same time:

- Object storage (Tencent COS `webclip-1381111088` in `ap-shanghai`) is private read/write; desktop clients must hold **zero** COS credentials.
- The server (`apps/server`) only needs read-only access (`QcloudCOSDataReadOnly`) to issue short-lived presigned GET URLs and must hold **zero** release-signing private keys.
- Compromising either the CDN/COS bucket or the server must not allow arbitrary unsigned code execution on user machines.

## Decision

1. **Offline Ed25519 Manifest Signing**:
   - Releases are signed offline via `apps/desktop/scripts/release-manifest.mjs`.
   - `releases/latest.json` contains `{ version, releasedAt, notes, assets: { [target]: { key, sha256, size } } }` — **never** ephemeral presigned URLs.
   - `releases/latest.json.sig` holds the Base64 Ed25519 signature over the exact raw UTF-8 bytes of `releases/latest.json`.
   - The private key resides only on the maintainer's local machine (`~/.clipopo/release-signing.pem`, mode `0600`), never in the repo or on `apps/server`. The SPKI Base64 public key is embedded in `apps/desktop/src/main/updater/ed25519.ts`.

2. **Private COS Presigned Delivery (`GET /v1/releases/latest`)**:
   - `apps/server` exposes a public, rate-limited `GET /v1/releases/latest` endpoint (optional `?target=` filter).
   - It reads `releases/latest.json` and `releases/latest.json.sig` via `@aws-sdk/client-s3` (virtual-hosted style, `requestChecksumCalculation: 'WHEN_REQUIRED'`, short 60s in-memory cache), validates asset keys strictly stay inside `releases/` without path traversal, and signs 15-minute (default 900s) SigV4 GET presigned URLs using `apps/server/src/releases/s3-presign.ts`.
   - Returns `{ manifestRaw, signature, downloadUrls, expiresAt }` wrapped in standard `ResultEnvelope`.

3. **Silent Background Download, Dual Verification, and Pre-Unpack**:
   - Desktop main process checks `CLIPOPO_UPDATE_SERVER_URL/v1/releases/latest?target=<target>` 8 seconds after startup and every 4 hours (packaged builds by default; dev builds only when `CLIPOPO_ENABLE_DEV_UPDATER=1`).
   - First verification: Ed25519 verifies `manifestRaw` raw bytes against `signature`. Invalid signatures are discarded silently.
   - If SemVer confirms a newer version, streams the archive to `userData/updates/<version>/package.zip.part` with HTTP `Range` resume. If a presigned URL returns `403` (expired), it refreshes `/v1/releases/latest` once and resumes.
   - Second verification: checks exact byte size and SHA-256 against the signed manifest asset, then pre-unpacks to `unpacked/` (`ditto -x -k` on macOS, `tar -xf` on Windows) and verifies the entry binary (`Clipopo.app/Contents/MacOS/Clipopo` or `Clipopo.exe`), writing `ready.json`.
   - Cached `ready.json` packages are restored on startup so interrupted restarts show the button immediately without re-downloading.

4. **Header Bar Pill Button & Detached Swap-and-Restart**:
   - Renderer remains silent during `idle`, `checking`, and `downloading`.
   - Only when `status === 'ready' || status === 'installing'` does `HeaderBar` show a prominent `更新 vX.Y.Z` pill button on the right side.
   - Clicking `更新` verifies install-directory writability:
     - **Writable**: spawns a detached swap script (`apply-update.sh` / `apply-update.cmd`), gracefully quits the app to release SQLite/file locks, waits for old PID exit, backs up the old app, swaps in the new app (with automatic rollback on failure), relaunches the new app, and cleans up backup/staging files.
     - **Read-only / non-writable**: opens the pre-unpacked folder via `shell.openPath` and informs the user via toast.

## Consequences

- Zero commercial certificate cost for internal/beta distribution while maintaining cryptographic integrity (Ed25519 + SHA-256) and least-privilege COS isolation.
- On macOS, because current builds are ad-hoc signed (`codesign --sign -`), macOS Keychain may prompt once after a replacement restart to allow `safeStorage` access to saved tokens/BYOK keys.
- Future evolution: moving to Apple Developer ID + notarization removes the Keychain re-prompt; adding an `app.asar` delta manifest field can shrink routine updates from ~230–276MB to a few MB.
