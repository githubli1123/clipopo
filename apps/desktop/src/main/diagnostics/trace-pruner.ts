import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  LOCAL_DIAGNOSTICS_MAX_BYTES,
  LOCAL_DIAGNOSTICS_MAX_HEAVY_BUNDLES,
  LOCAL_DIAGNOSTICS_MAX_TRACES,
  LOCAL_DIAGNOSTICS_RETENTION_DAYS,
} from '@clipopo/shared';
import type { DiagnosticsStorageStats } from './trace-types.js';

export interface TracePrunePolicy {
  readonly maxBytes: number;
  readonly maxTraces: number;
  readonly maxHeavyBundles: number;
  readonly retentionDays: number;
}

export const DEFAULT_TRACE_PRUNE_POLICY: TracePrunePolicy = {
  maxBytes: LOCAL_DIAGNOSTICS_MAX_BYTES,
  maxTraces: LOCAL_DIAGNOSTICS_MAX_TRACES,
  maxHeavyBundles: LOCAL_DIAGNOSTICS_MAX_HEAVY_BUNDLES,
  retentionDays: LOCAL_DIAGNOSTICS_RETENTION_DAYS,
};

interface MeasuredTraceFolder {
  readonly name: string;
  readonly dirPath: string;
  readonly mtimeMs: number;
  bytes: number;
  hasHeavy: boolean;
}

const HEAVY_FILENAMES = ['captured.html.gz', 'page.jpg', 'output.md'] as const;

async function measureFolder(dirPath: string, name: string): Promise<MeasuredTraceFolder | null> {
  try {
    const folderStat = await stat(dirPath);
    if (!folderStat.isDirectory()) return null;
    const files = await readdir(dirPath, { withFileTypes: true });
    let bytes = 0;
    let hasHeavy = false;
    let newestMtime = folderStat.mtimeMs;
    for (const file of files) {
      if (!file.isFile()) continue;
      const fStat = await stat(join(dirPath, file.name)).catch(() => null);
      if (!fStat) continue;
      bytes += fStat.size;
      if (fStat.mtimeMs > newestMtime) newestMtime = fStat.mtimeMs;
      if ((HEAVY_FILENAMES as readonly string[]).includes(file.name)) {
        hasHeavy = true;
      }
    }
    return { name, dirPath, mtimeMs: newestMtime, bytes, hasHeavy };
  } catch {
    return null;
  }
}

async function listMeasuredFolders(rootDir: string): Promise<MeasuredTraceFolder[]> {
  const entries = await readdir(rootDir, { withFileTypes: true }).catch(() => []);
  const measured: MeasuredTraceFolder[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const info = await measureFolder(join(rootDir, entry.name), entry.name);
    if (info) measured.push(info);
  }
  // Oldest first by folder name (timestamp prefix) with mtime fallback
  measured.sort((a, b) => a.name.localeCompare(b.name) || a.mtimeMs - b.mtimeMs);
  return measured;
}

async function stripHeavyFiles(folder: MeasuredTraceFolder): Promise<number> {
  let freed = 0;
  for (const fname of HEAVY_FILENAMES) {
    const filePath = join(folder.dirPath, fname);
    const fStat = await stat(filePath).catch(() => null);
    if (!fStat) continue;
    await rm(filePath, { force: true }).catch(() => undefined);
    freed += fStat.size;
  }
  folder.bytes = Math.max(0, folder.bytes - freed);
  folder.hasHeavy = false;
  return freed;
}

export async function pruneLocalTraceDirectory(
  rootDir: string,
  policy: TracePrunePolicy = DEFAULT_TRACE_PRUNE_POLICY,
  nowMs: number = Date.now(),
): Promise<{ readonly removedFolders: number; readonly freedBytes: number }> {
  const folders = await listMeasuredFolders(rootDir);
  if (folders.length === 0) {
    return { removedFolders: 0, freedBytes: 0 };
  }

  let removedFolders = 0;
  let freedBytes = 0;
  const cutoffMs = nowMs - policy.retentionDays * 86_400_000;
  const kept: MeasuredTraceFolder[] = [];

  for (const folder of folders) {
    if (folder.mtimeMs < cutoffMs) {
      await rm(folder.dirPath, { recursive: true, force: true }).catch(() => undefined);
      removedFolders += 1;
      freedBytes += folder.bytes;
    } else {
      kept.push(folder);
    }
  }

  // Enforce maxHeavyBundles (keep newest N heavy folders)
  const heavyFolders = kept.filter((f) => f.hasHeavy);
  const excessHeavy = heavyFolders.length - policy.maxHeavyBundles;
  if (excessHeavy > 0) {
    for (const folder of heavyFolders.slice(0, excessHeavy)) {
      freedBytes += await stripHeavyFiles(folder);
    }
  }

  // Enforce maxTraces and maxBytes (delete oldest folders first)
  let totalBytes = kept.reduce((acc, f) => acc + f.bytes, 0);
  let startIdx = 0;
  while (
    startIdx < kept.length &&
    (kept.length - startIdx > policy.maxTraces || totalBytes > policy.maxBytes)
  ) {
    const victim = kept[startIdx];
    startIdx += 1;
    if (!victim) break;
    await rm(victim.dirPath, { recursive: true, force: true }).catch(() => undefined);
    removedFolders += 1;
    freedBytes += victim.bytes;
    totalBytes = Math.max(0, totalBytes - victim.bytes);
  }

  return { removedFolders, freedBytes };
}

export async function getLocalTraceStorageStats(
  rootDir: string,
  maxBytes: number = LOCAL_DIAGNOSTICS_MAX_BYTES,
): Promise<DiagnosticsStorageStats> {
  const folders = await listMeasuredFolders(rootDir);
  const totalBytes = folders.reduce((acc, f) => acc + f.bytes, 0);
  return {
    traceCount: folders.length,
    totalBytes,
    maxBytes,
    rootDir,
  };
}

export async function clearLocalTraceDirectory(
  rootDir: string,
): Promise<{ readonly removedCount: number; readonly freedBytes: number }> {
  const folders = await listMeasuredFolders(rootDir);
  let freedBytes = 0;
  for (const folder of folders) {
    await rm(folder.dirPath, { recursive: true, force: true }).catch(() => undefined);
    freedBytes += folder.bytes;
  }
  return { removedCount: folders.length, freedBytes };
}
