import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { LoggerPort } from '@clipopo/core';
import type { ReleaseAsset, ReleaseTarget } from '@clipopo/shared';
import { getWindowsSystemRoot } from '../env.js';

const execFileAsync = promisify(execFile);
const DEFAULT_MAX_ATTEMPTS = 4;
const DEFAULT_RETRY_DELAY_MS = 1_500;

export interface ReadyUpdateRecord {
  readonly version: string;
  readonly notes: string;
  readonly target: ReleaseTarget;
  readonly sha256: string;
  readonly size: number;
  readonly stageDir: string;
  readonly unpackedDir: string;
}

export function isAllowedDownloadUrl(
  rawUrl: string,
  updateServerUrl: string,
  allowInsecureLocalHttp: boolean,
): boolean {
  let target: URL;
  let server: URL;
  try {
    target = new URL(rawUrl);
    server = new URL(updateServerUrl);
  } catch {
    return false;
  }

  const host = target.hostname.toLowerCase();
  const serverHost = server.hostname.toLowerCase();
  const isLocal = host === '127.0.0.1' || host === 'localhost';
  const hostAllowed = host === serverHost || host.endsWith('.myqcloud.com');
  if (!hostAllowed) {
    return false;
  }
  if (target.protocol === 'https:') {
    return true;
  }
  return allowInsecureLocalHttp && target.protocol === 'http:' && isLocal && host === serverHost;
}

export function getExpectedAppEntry(unpackedDir: string, target: ReleaseTarget): string {
  return target.startsWith('darwin-')
    ? join(unpackedDir, 'Clipopo.app', 'Contents', 'MacOS', 'Clipopo')
    : join(unpackedDir, 'Clipopo.exe');
}

export async function verifyFileSizeAndSha256(
  filePath: string,
  expectedSize: number,
  expectedSha256: string,
): Promise<boolean> {
  const info = await stat(filePath).catch(() => null);
  if (!info || !info.isFile() || info.size !== expectedSize) {
    return false;
  }
  const hasher = createHash('sha256');
  const stream = createReadStream(filePath);
  for await (const chunk of stream) {
    hasher.update(chunk as Uint8Array);
  }
  return hasher.digest('hex').toLowerCase() === expectedSha256.toLowerCase();
}

function escapePowerShellSingleQuoted(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export async function defaultExtractArchive(
  zipPath: string,
  unpackedDir: string,
  target: ReleaseTarget,
): Promise<void> {
  await rm(unpackedDir, { recursive: true, force: true });
  await mkdir(unpackedDir, { recursive: true });
  if (target.startsWith('darwin-')) {
    await execFileAsync('ditto', ['-x', '-k', zipPath, unpackedDir]);
    return;
  }

  const systemTar = join(getWindowsSystemRoot(), 'System32', 'tar.exe');
  const tarBin = existsSync(systemTar) ? systemTar : 'tar';
  try {
    await execFileAsync(tarBin, ['-xf', zipPath, '-C', unpackedDir], { windowsHide: true });
  } catch {
    await rm(unpackedDir, { recursive: true, force: true });
    await mkdir(unpackedDir, { recursive: true });
    const command =
      `Expand-Archive -LiteralPath ${escapePowerShellSingleQuoted(zipPath)} ` +
      `-DestinationPath ${escapePowerShellSingleQuoted(unpackedDir)} -Force`;
    await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-Command',
        command,
      ],
      { windowsHide: true },
    );
  }
}

async function streamResponseToFile(
  response: Response,
  destPath: string,
  append: boolean,
): Promise<void> {
  if (!response.body) {
    throw new Error('Download response missing body stream');
  }
  const writer = createWriteStream(destPath, { flags: append ? 'a' : 'w' });
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  let writerErrored = false;
  writer.once('error', () => {
    writerErrored = true;
  });
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      const chunk = step.value;
      if (chunk.byteLength > 0 && !writer.write(chunk)) {
        await new Promise<void>((resolveDrain, rejectDrain) => {
          writer.once('drain', () => resolveDrain());
          writer.once('error', (err) => rejectDrain(err));
        });
      }
    }
    await new Promise<void>((resolveFinish, rejectFinish) => {
      writer.once('finish', () => resolveFinish());
      writer.once('error', (err) => rejectFinish(err));
      writer.end();
    });
  } catch (error: unknown) {
    if (!writerErrored && !writer.destroyed) {
      await new Promise<void>((resolveFlush) => {
        writer.once('finish', () => resolveFlush());
        writer.once('error', () => resolveFlush());
        writer.end();
      });
    } else {
      writer.destroy();
    }
    throw error;
  }
}

export interface DownloadAndStageDeps {
  readonly updatesDir: string;
  readonly version: string;
  readonly notes: string;
  readonly target: ReleaseTarget;
  readonly asset: ReleaseAsset;
  readonly initialUrl: string;
  readonly updateServerUrl: string;
  readonly allowInsecureLocalHttp: boolean;
  readonly refreshUrl: () => Promise<string | null>;
  readonly logger: LoggerPort;
  readonly fetchImpl?: typeof fetch;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly extractArchive?: (
    zipPath: string,
    unpackedDir: string,
    target: ReleaseTarget,
  ) => Promise<void>;
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function downloadWithResume(deps: DownloadAndStageDeps, partPath: string): Promise<void> {
  const fetchFn = deps.fetchImpl ?? fetch;
  const maxAttempts = Math.max(1, deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const retryDelayMs = Math.max(0, deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
  let currentUrl = deps.initialUrl;
  let refreshedOnce = false;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (!isAllowedDownloadUrl(currentUrl, deps.updateServerUrl, deps.allowInsecureLocalHttp)) {
      throw new Error('Disallowed update download URL');
    }

    const existingStat = await stat(partPath).catch(() => null);
    let offset = existingStat && existingStat.isFile() ? existingStat.size : 0;
    if (offset > deps.asset.size) {
      await rm(partPath, { force: true });
      offset = 0;
    }
    if (offset === deps.asset.size) {
      return;
    }

    try {
      const headers: Record<string, string> =
        offset > 0 ? { Range: `bytes=${String(offset)}-` } : {};
      const response = await fetchFn(currentUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(10 * 60_000),
      });

      if (response.status === 403 && !refreshedOnce) {
        refreshedOnce = true;
        const nextUrl = await deps.refreshUrl();
        if (!nextUrl) {
          throw new Error('Failed to refresh expired update download URL');
        }
        currentUrl = nextUrl;
        continue;
      }
      if (response.status >= 500 && attempt < maxAttempts) {
        lastError = new Error(`Update download failed with HTTP ${String(response.status)}`);
        await delay(retryDelayMs * attempt);
        continue;
      }
      if (!response.ok) {
        throw new Error(`Update download failed with HTTP ${String(response.status)}`);
      }

      const append = offset > 0 && response.status === 206;
      if (offset > 0 && !append) {
        await rm(partPath, { force: true });
      }
      await streamResponseToFile(response, partPath, append);

      const postStat = await stat(partPath).catch(() => null);
      if (postStat && postStat.size < deps.asset.size && attempt < maxAttempts) {
        lastError = new Error(
          `Incomplete update download (${String(postStat.size)}/${String(deps.asset.size)})`,
        );
        await delay(retryDelayMs * attempt);
        continue;
      }
      return;
    } catch (error: unknown) {
      lastError = error;
      const msg = error instanceof Error ? error.message : String(error);
      if (
        msg.startsWith('Disallowed ') ||
        msg.startsWith('Failed to refresh') ||
        /^Update download failed with HTTP 4\d\d$/.test(msg)
      ) {
        throw error;
      }
      if (attempt < maxAttempts) {
        deps.logger.warn('update download attempt failed; retrying with resume', {
          attempt,
          message: msg,
        });
        await delay(retryDelayMs * attempt);
        continue;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Update download failed');
}

export async function readCachedReadyUpdate(
  updatesDir: string,
  expectedTarget: ReleaseTarget,
): Promise<ReadyUpdateRecord | null> {
  const entries = await readdir(updatesDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const readyPath = join(updatesDir, entry.name, 'ready.json');
    if (!existsSync(readyPath)) continue;
    try {
      const parsed = JSON.parse(await readFile(readyPath, 'utf8')) as Partial<ReadyUpdateRecord>;
      if (
        typeof parsed.version !== 'string' ||
        typeof parsed.notes !== 'string' ||
        parsed.target !== expectedTarget ||
        typeof parsed.sha256 !== 'string' ||
        typeof parsed.size !== 'number' ||
        typeof parsed.stageDir !== 'string' ||
        typeof parsed.unpackedDir !== 'string'
      ) {
        continue;
      }
      const entryPath = getExpectedAppEntry(parsed.unpackedDir, expectedTarget);
      if (existsSync(entryPath)) {
        return parsed as ReadyUpdateRecord;
      }
    } catch {
      // Ignore corrupt ready marker
    }
  }
  return null;
}

export async function cleanupStaleUpdateDirs(
  updatesDir: string,
  keepVersion: string | null,
): Promise<void> {
  const entries = await readdir(updatesDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (keepVersion !== null && entry.name === keepVersion) continue;
    await rm(join(updatesDir, entry.name), { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function downloadAndStageUpdate(
  deps: DownloadAndStageDeps,
): Promise<ReadyUpdateRecord> {
  const stageDir = join(deps.updatesDir, deps.version);
  const partPath = join(stageDir, 'package.zip.part');
  const zipPath = join(stageDir, 'package.zip');
  const unpackedDir = join(stageDir, 'unpacked');
  const readyPath = join(stageDir, 'ready.json');

  await mkdir(stageDir, { recursive: true });

  const alreadyValid = await verifyFileSizeAndSha256(zipPath, deps.asset.size, deps.asset.sha256);
  if (!alreadyValid) {
    await downloadWithResume(deps, partPath);
    const valid = await verifyFileSizeAndSha256(partPath, deps.asset.size, deps.asset.sha256);
    if (!valid) {
      await rm(partPath, { force: true }).catch(() => undefined);
      throw new Error('Downloaded update failed size or SHA-256 verification');
    }
    await rename(partPath, zipPath);
  }

  const extractor = deps.extractArchive ?? defaultExtractArchive;
  await extractor(zipPath, unpackedDir, deps.target);

  const expectedEntry = getExpectedAppEntry(unpackedDir, deps.target);
  if (!existsSync(expectedEntry)) {
    await rm(unpackedDir, { recursive: true, force: true }).catch(() => undefined);
    throw new Error(`Extracted update missing expected entry: ${expectedEntry}`);
  }

  const record: ReadyUpdateRecord = {
    version: deps.version,
    notes: deps.notes,
    target: deps.target,
    sha256: deps.asset.sha256.toLowerCase(),
    size: deps.asset.size,
    stageDir,
    unpackedDir,
  };
  await writeFile(readyPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  await rm(zipPath, { force: true }).catch(() => undefined);
  await cleanupStaleUpdateDirs(deps.updatesDir, deps.version);

  deps.logger.info('app update downloaded, verified, and staged', {
    version: deps.version,
    target: deps.target,
  });
  return record;
}
