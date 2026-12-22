import type { VideoTranscriptSegment } from '@clipopo/shared';

const TIMESTAMP_LINE_RE =
  /^((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})(?:\s.*)?$/;
const INLINE_TAG_RE = /<[^>]+>/g;

function parseCueTime(raw: string): number {
  const normalized = raw.replace(',', '.').trim();
  const parts = normalized.split(':').map((p) => Number.parseFloat(p));
  if (parts.some((n) => !Number.isFinite(n))) {
    return 0;
  }
  if (parts.length === 3) {
    return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
  }
  if (parts.length === 2) {
    return (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
  }
  return 0;
}

function cleanCueText(raw: string): string {
  return raw
    .replace(INLINE_TAG_RE, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function appendDedupSegment(
  target: VideoTranscriptSegment[],
  startSec: number,
  endSec: number,
  text: string,
): void {
  if (!text) {
    return;
  }
  const prev = target[target.length - 1];
  if (prev && prev.text === text) {
    if (endSec > prev.endSec) {
      target[target.length - 1] = { ...prev, endSec };
    }
    return;
  }
  target.push({
    startSec: Math.max(0, startSec),
    endSec: Math.max(startSec, endSec),
    text,
  });
}

function parseCueBlocks(content: string, skipVttHeaders: boolean): VideoTranscriptSegment[] {
  const segments: VideoTranscriptSegment[] = [];
  const blocks = content.replace(/^\uFEFF/, '').split(/\r?\n\s*\r?\n/);

  for (const rawBlock of blocks) {
    const lines = rawBlock
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length === 0) continue;

    const first = lines[0] ?? '';
    if (
      skipVttHeaders &&
      (first.startsWith('WEBVTT') || first.startsWith('NOTE') || first.startsWith('STYLE'))
    ) {
      continue;
    }

    const timingIdx = lines.findIndex((line) => TIMESTAMP_LINE_RE.test(line));
    if (timingIdx === -1) continue;
    const timingMatch = TIMESTAMP_LINE_RE.exec(lines[timingIdx] ?? '');
    if (!timingMatch?.[1] || !timingMatch[2]) continue;

    const startSec = parseCueTime(timingMatch[1]);
    const endSec = parseCueTime(timingMatch[2]);
    const text = cleanCueText(lines.slice(timingIdx + 1).join(' '));
    appendDedupSegment(segments, startSec, endSec, text);
  }

  return segments;
}

export function parseVttSubtitles(content: string): VideoTranscriptSegment[] {
  return parseCueBlocks(content, true);
}

export function parseSrtSubtitles(content: string): VideoTranscriptSegment[] {
  return parseCueBlocks(content, false);
}

interface RawJson3Event {
  readonly tStartMs?: unknown;
  readonly dDurationMs?: unknown;
  readonly segs?: readonly { readonly utf8?: unknown }[];
}

export function parseJson3Subtitles(content: string): VideoTranscriptSegment[] {
  try {
    const raw: unknown = JSON.parse(content);
    if (!raw || typeof raw !== 'object') {
      return [];
    }
    const eventsRaw = (raw as { readonly events?: unknown }).events;
    if (!Array.isArray(eventsRaw)) {
      return [];
    }
    const segments: VideoTranscriptSegment[] = [];
    for (const item of eventsRaw as readonly unknown[]) {
      if (!item || typeof item !== 'object') continue;
      const ev = item as RawJson3Event;
      const startMs =
        typeof ev.tStartMs === 'number' && Number.isFinite(ev.tStartMs) ? ev.tStartMs : 0;
      const durMs =
        typeof ev.dDurationMs === 'number' && Number.isFinite(ev.dDurationMs) ? ev.dDurationMs : 0;
      const segsRaw: readonly unknown[] = Array.isArray(ev.segs)
        ? (ev.segs as readonly unknown[])
        : [];
      const text = cleanCueText(
        segsRaw
          .map((s) =>
            s &&
            typeof s === 'object' &&
            typeof (s as { readonly utf8?: unknown }).utf8 === 'string'
              ? (s as { readonly utf8: string }).utf8
              : '',
          )
          .join(''),
      );
      appendDedupSegment(segments, startMs / 1000, (startMs + durMs) / 1000, text);
    }
    return segments;
  } catch {
    return [];
  }
}

const ASS_OVERRIDE_RE = /\{[^}]*\}/g;

function cleanAssText(raw: string): string {
  return cleanCueText(
    raw
      .replace(ASS_OVERRIDE_RE, '')
      .replace(/\\[Nn]/g, ' ')
      .replace(/\\h/g, ' '),
  );
}

export function parseAssSubtitles(content: string): VideoTranscriptSegment[] {
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
  let inEvents = false;
  let startIdx = 1;
  let endIdx = 2;
  let textIdx = 9;
  let fieldCount = 10;
  const segments: VideoTranscriptSegment[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;
    if (/^\[.+\]$/.test(line)) {
      inEvents = line.toLowerCase() === '[events]';
      continue;
    }
    if (!inEvents) continue;

    if (line.toLowerCase().startsWith('format:')) {
      const cols = line
        .slice(7)
        .split(',')
        .map((c) => c.trim().toLowerCase());
      const s = cols.indexOf('start');
      const e = cols.indexOf('end');
      const t = cols.indexOf('text');
      if (s >= 0 && e >= 0 && t >= 0) {
        startIdx = s;
        endIdx = e;
        textIdx = t;
        fieldCount = cols.length;
      }
      continue;
    }

    if (!line.toLowerCase().startsWith('dialogue:')) continue;
    const payload = line.slice(9).trim();
    const parts = payload.split(',');
    if (parts.length < fieldCount) continue;
    const startRaw = parts[startIdx];
    const endRaw = parts[endIdx];
    const textRaw = parts.slice(textIdx).join(',');
    if (!startRaw || !endRaw) continue;
    const startSec = parseCueTime(startRaw);
    const endSec = parseCueTime(endRaw);
    const text = cleanAssText(textRaw);
    appendDedupSegment(segments, startSec, endSec, text);
  }

  return segments;
}

export function parseSubtitleContent(
  content: string,
  extOrFormat: string,
): VideoTranscriptSegment[] {
  const hint = extOrFormat.toLowerCase();
  if (hint.endsWith('.json3') || hint.endsWith('.json') || hint === 'json3') {
    return parseJson3Subtitles(content);
  }
  if (hint.endsWith('.ass') || hint.endsWith('.ssa') || hint === 'ass' || hint === 'ssa') {
    return parseAssSubtitles(content);
  }
  if (hint.endsWith('.vtt') || hint === 'vtt') {
    return parseVttSubtitles(content);
  }
  if (hint.endsWith('.srt') || hint === 'srt') {
    return parseSrtSubtitles(content);
  }
  const vtt = parseVttSubtitles(content);
  return vtt.length > 0 ? vtt : parseSrtSubtitles(content);
}
