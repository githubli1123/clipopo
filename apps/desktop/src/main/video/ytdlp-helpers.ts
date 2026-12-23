import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { VideoQualityCap } from '@clipopo/shared';
import type { YtDlpVideoMeta } from './ytdlp-service.js';

export function buildVideoFormatSelector(qualityCap: VideoQualityCap): string {
  switch (qualityCap) {
    case '720p':
      return 'bv*[height<=720][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]/b';
    case '1080p':
      return 'bv*[height<=1080][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b';
    case 'best':
      return 'bv*[vcodec^=avc1]+ba[ext=m4a]/bv*+ba/b';
  }
}

export function detectJsRuntimeName(execPath: string): string {
  const name = basename(execPath).toLowerCase();
  if (name.includes('deno')) return 'deno';
  if (name.includes('qjs') || name.includes('quickjs')) return 'quickjs';
  return 'node';
}

function asPositiveNumber(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

function asNonEmptyString(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
}

export function parseMetadataJson(stdout: string): YtDlpVideoMeta | null {
  try {
    const raw: unknown = JSON.parse(stdout);
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    const id = asNonEmptyString(obj['id']);
    const title = asNonEmptyString(obj['title']) ?? id;
    if (!id || !title) return null;
    const uploader = asNonEmptyString(obj['uploader']) ?? asNonEmptyString(obj['channel']);
    const durationSec = asPositiveNumber(obj['duration']);
    const thumbnailUrl = asNonEmptyString(obj['thumbnail']);
    const filesizeApprox =
      asPositiveNumber(obj['filesize_approx']) ?? asPositiveNumber(obj['filesize']);
    const width = asPositiveNumber(obj['width']);
    const height = asPositiveNumber(obj['height']);
    const webpageUrl = asNonEmptyString(obj['webpage_url']);
    return {
      id,
      title,
      ...(uploader ? { uploader } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      ...(filesizeApprox !== undefined ? { filesizeApprox } : {}),
      ...(width !== undefined ? { width: Math.floor(width) } : {}),
      ...(height !== undefined ? { height: Math.floor(height) } : {}),
      ...(webpageUrl ? { webpageUrl } : {}),
    };
  } catch {
    return null;
  }
}

function lastNonEmptyLine(text: string): string | undefined {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim();
    if (line) return line;
  }
  return undefined;
}

export async function resolveDownloadedFilePath(
  filepathRecordPath: string,
  stdoutFallback: string,
): Promise<string | undefined> {
  try {
    const recorded = await readFile(filepathRecordPath, 'utf8');
    const candidate = lastNonEmptyLine(recorded);
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  } catch {
    // Fallback to stdout last line (e.g., older mocks or stdout-only runs)
  }
  const stdoutCandidate = lastNonEmptyLine(stdoutFallback);
  if (stdoutCandidate && existsSync(stdoutCandidate)) {
    return stdoutCandidate;
  }
  return undefined;
}
