import type { AbortSignalLike } from '@clipopo/core';
import type { VideoTranscriptSegment } from '@clipopo/shared';

interface DashScopeSentence {
  readonly begin_time?: unknown;
  readonly end_time?: unknown;
  readonly text?: unknown;
}

interface DashScopeTranscript {
  readonly text?: unknown;
  readonly sentences?: readonly DashScopeSentence[];
}

export function strField(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

export function sleepWithAbort(ms: number, signal?: AbortSignalLike): Promise<void> {
  if (signal?.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort);
  });
}

export async function withCombinedSignal<T>(
  signal: AbortSignalLike | undefined,
  timeoutMs: number,
  fn: (combinedSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!signal) {
    return fn(timeoutSignal);
  }
  if (signal instanceof AbortSignal) {
    return fn(AbortSignal.any([signal, timeoutSignal]));
  }
  const controller = new AbortController();
  const onAbort = (): void => {
    controller.abort();
  };
  if (signal.aborted) {
    controller.abort();
  } else {
    signal.addEventListener('abort', onAbort);
  }
  try {
    return await fn(AbortSignal.any([controller.signal, timeoutSignal]));
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export function parseDashScopeLanguageHints(raw?: string): string[] {
  if (!raw?.trim()) {
    return ['zh', 'en'];
  }
  const list = raw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? list : ['zh', 'en'];
}

export function parseDashScopeTranscriptionJson(raw: unknown): VideoTranscriptSegment[] {
  if (!raw || typeof raw !== 'object') return [];
  const transcriptsRaw = (raw as { readonly transcripts?: unknown }).transcripts;
  if (!Array.isArray(transcriptsRaw)) return [];

  const segments: VideoTranscriptSegment[] = [];
  for (const item of transcriptsRaw as readonly DashScopeTranscript[]) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.sentences) && item.sentences.length > 0) {
      for (const rawSentence of item.sentences as readonly unknown[]) {
        if (!rawSentence || typeof rawSentence !== 'object') continue;
        const s = rawSentence as DashScopeSentence;
        const text = strField(s.text);
        if (!text) continue;
        const startMs =
          typeof s.begin_time === 'number' && Number.isFinite(s.begin_time) ? s.begin_time : 0;
        const endMs =
          typeof s.end_time === 'number' && Number.isFinite(s.end_time) ? s.end_time : startMs;
        const startSec = Math.max(0, startMs / 1000);
        const endSec = Math.max(startSec, endMs / 1000);
        segments.push({ startSec, endSec, text });
      }
      continue;
    }
    const text = strField(item.text);
    if (text) {
      segments.push({ startSec: 0, endSec: 0, text });
    }
  }
  return segments;
}
