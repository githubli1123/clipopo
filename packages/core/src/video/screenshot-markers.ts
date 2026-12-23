import { formatBlobUri, formatVideoTimestamp, formatVideoTimestampLink } from '@clipopo/shared';

export interface ScreenshotMarker {
  readonly raw: string;
  readonly seconds: number;
  readonly label: string;
}

const SCREENSHOT_MARKER_GLOBAL_RE = /\[Screenshot-(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]/gi;

function toValidSeconds(
  hoursRaw: string | undefined,
  minsRaw: string,
  secsRaw: string,
): number | null {
  const hours = hoursRaw !== undefined ? Number.parseInt(hoursRaw, 10) : 0;
  const mins = Number.parseInt(minsRaw, 10);
  const secs = Number.parseInt(secsRaw, 10);
  if (!Number.isFinite(hours) || !Number.isFinite(mins) || !Number.isFinite(secs)) {
    return null;
  }
  if (secs >= 60 || (hoursRaw !== undefined && mins >= 60)) {
    return null;
  }
  return hours * 3600 + mins * 60 + secs;
}

export function parseScreenshotMarkers(markdown: string): ScreenshotMarker[] {
  const seen = new Set<number>();
  const markers: ScreenshotMarker[] = [];

  for (const match of markdown.matchAll(SCREENSHOT_MARKER_GLOBAL_RE)) {
    const raw = match[0];
    const minsRaw = match[2];
    const secsRaw = match[3];
    if (!minsRaw || !secsRaw) {
      continue;
    }
    const seconds = toValidSeconds(match[1], minsRaw, secsRaw);
    if (seconds === null || seen.has(seconds)) {
      continue;
    }
    seen.add(seconds);
    markers.push({
      raw,
      seconds,
      label: formatVideoTimestamp(seconds),
    });
  }

  return markers;
}

export function replaceScreenshotMarkers(
  markdown: string,
  blobHashBySecond: ReadonlyMap<number, string>,
): string {
  if (!markdown.toLowerCase().includes('[screenshot-')) {
    return markdown;
  }
  const replaced = markdown.replace(
    SCREENSHOT_MARKER_GLOBAL_RE,
    (raw, hoursRaw: string | undefined, minsRaw: string, secsRaw: string) => {
      const seconds = toValidSeconds(hoursRaw, minsRaw, secsRaw);
      if (seconds === null) {
        return raw;
      }
      const hash = blobHashBySecond.get(seconds);
      if (!hash) {
        return formatVideoTimestampLink(seconds);
      }
      return `![关键帧 ${formatVideoTimestamp(seconds)}](${formatBlobUri(hash)})`;
    },
  );
  return replaced.replace(/\n{3,}/g, '\n\n').trim();
}
