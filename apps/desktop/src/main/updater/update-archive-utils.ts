import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ReleaseTarget } from '@clipopo/shared';
import { getWindowsSystemRoot } from '../env.js';

const execFileAsync = promisify(execFile);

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
