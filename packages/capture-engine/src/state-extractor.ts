import type { CaptureMediaHint, CaptureMetaHints } from '@clipopo/shared';
import type { SiteCaptureSpec, StateExtractorId } from './sites.js';

export interface ExtractedPageState {
  readonly metaHints: CaptureMetaHints;
  readonly mediaHints: CaptureMediaHint[];
}

export interface StateExtractorConfig {
  readonly extractorId?: StateExtractorId;
  readonly maxMediaHints: number;
}

export function runPageStateExtractor(
  doc: Document,
  win: Record<string, unknown>,
  config: StateExtractorConfig,
): ExtractedPageState {
  if (config.extractorId !== 'xiaohongshu') {
    return { metaHints: {}, mediaHints: [] };
  }

  const unwrap = (val: unknown): unknown => {
    if (val && typeof val === 'object' && '_value' in val) {
      return (val as { _value?: unknown })._value;
    }
    return val;
  };

  const asRecord = (val: unknown): Record<string, unknown> | null => {
    const u = unwrap(val);
    return u && typeof u === 'object' && !Array.isArray(u) ? (u as Record<string, unknown>) : null;
  };

  const asArray = (val: unknown): unknown[] => {
    const u = unwrap(val);
    return Array.isArray(u) ? u : [];
  };

  const asString = (val: unknown): string | undefined => {
    const u = unwrap(val);
    if (typeof u !== 'string') return undefined;
    const trimmed = u.trim();
    return trimmed || undefined;
  };

  const asPositiveInt = (val: unknown): number | undefined => {
    const u = unwrap(val);
    if (typeof u !== 'number' || !Number.isFinite(u) || u <= 0) return undefined;
    return Math.round(u);
  };

  const normalizeXhsUrl = (raw: unknown): string | undefined => {
    const str = asString(raw);
    if (!str) return undefined;
    try {
      const parsed = new URL(str, doc.URL || 'https://www.xiaohongshu.com');
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return undefined;
      }
      if (
        parsed.protocol === 'http:' &&
        (parsed.hostname.endsWith('xhscdn.com') || parsed.hostname.endsWith('xiaohongshu.com'))
      ) {
        parsed.protocol = 'https:';
      }
      return parsed.href;
    } catch {
      return undefined;
    }
  };

  const pickStreamUrl = (streamObj: Record<string, unknown> | null): string | undefined => {
    if (!streamObj) return undefined;
    for (const codec of ['h264', 'h265', 'av1']) {
      const variants = asArray(streamObj[codec]);
      const first = asRecord(variants[0]);
      if (!first) continue;
      const master = normalizeXhsUrl(first['masterUrl']);
      if (master) return master;
      const backups = asArray(first['backupUrls']);
      const backup = normalizeXhsUrl(backups[0]);
      if (backup) return backup;
    }
    return undefined;
  };

  const formatDate = (rawTime: unknown): string | undefined => {
    const u = unwrap(rawTime);
    if (typeof u !== 'number' || !Number.isFinite(u) || u <= 0) return undefined;
    const ms = u < 1e12 ? u * 1000 : u;
    const dt = new Date(ms);
    if (Number.isNaN(dt.getTime())) return undefined;
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  const findNoteObject = (): Record<string, unknown> | null => {
    const state = asRecord(win['__INITIAL_STATE__']);
    if (!state) return null;

    const noteSlice = asRecord(state['note']);
    const detailMap = asRecord(noteSlice?.['noteDetailMap']);
    if (detailMap) {
      const urlMatch = /\/(?:explore|discovery\/item)\/([a-zA-Z0-9]+)/.exec(doc.URL || '');
      const urlNoteId = urlMatch?.[1];
      if (urlNoteId) {
        const matchedEntry = asRecord(detailMap[urlNoteId]);
        const matchedNote = asRecord(matchedEntry?.['note']);
        if (matchedNote) return matchedNote;
      }
      for (const entryVal of Object.values(detailMap)) {
        const entry = asRecord(entryVal);
        const note = asRecord(entry?.['note']);
        if (note) return note;
      }
    }

    const noteDataSlice = asRecord(state['noteData']);
    const nestedData = asRecord(noteDataSlice?.['data']);
    return asRecord(nestedData?.['noteData']) ?? asRecord(noteDataSlice?.['noteData']);
  };

  const note = findNoteObject();
  if (!note) {
    return { metaHints: {}, mediaHints: [] };
  }

  const desc = asString(note['desc']);
  const firstDescLine = desc
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0)
    ?.slice(0, 80);
  const title = asString(note['title']) ?? firstDescLine;
  const userObj = asRecord(note['user']);
  const author = asString(userObj?.['nickname'] ?? userObj?.['nickName']);
  const published = formatDate(note['time'] ?? note['lastUpdateTime']);

  const metaHints: CaptureMetaHints = {
    ...(title ? { title } : {}),
    ...(author ? { author } : {}),
    ...(published ? { published } : {}),
    ...(desc ? { description: desc } : {}),
  };

  const mediaHints: CaptureMediaHint[] = [];
  const imageList = asArray(note['imageList']);
  const firstImageRec = asRecord(imageList[0]);
  const firstPoster = normalizeXhsUrl(
    firstImageRec?.['urlDefault'] ?? firstImageRec?.['urlPre'] ?? firstImageRec?.['url'],
  );

  const videoRec = asRecord(note['video']);
  const videoMedia = asRecord(videoRec?.['media']);
  const videoStreamUrl = pickStreamUrl(asRecord(videoMedia?.['stream']));
  if (asString(note['type']) === 'video' && videoStreamUrl) {
    mediaHints.push({
      kind: 'video',
      url: videoStreamUrl,
      ...(firstPoster ? { posterUrl: firstPoster } : {}),
      title: title || '小红书视频',
      mimeType: 'video/mp4',
      provider: 'xiaohongshu',
    });
    return { metaHints, mediaHints };
  }

  for (let i = 0; i < imageList.length && mediaHints.length < config.maxMediaHints; i++) {
    const imgRec = asRecord(imageList[i]);
    if (!imgRec) continue;
    const infoList = asArray(imgRec['infoList']);
    const lastInfo = asRecord(infoList[infoList.length - 1]);
    const firstInfo = asRecord(infoList[0]);
    const staticUrl =
      normalizeXhsUrl(imgRec['urlDefault']) ??
      normalizeXhsUrl(imgRec['urlPre']) ??
      normalizeXhsUrl(lastInfo?.['url']) ??
      normalizeXhsUrl(firstInfo?.['url']) ??
      normalizeXhsUrl(imgRec['url']);
    if (!staticUrl) continue;

    const width = asPositiveInt(imgRec['width']);
    const height = asPositiveInt(imgRec['height']);
    const isLivePhoto = unwrap(imgRec['livePhoto']) === true;
    const motionUrl = isLivePhoto ? pickStreamUrl(asRecord(imgRec['stream'])) : undefined;

    if (isLivePhoto && motionUrl) {
      mediaHints.push({
        kind: 'live_photo',
        url: staticUrl,
        posterUrl: staticUrl,
        motionUrl,
        alt: `实况图 ${i + 1}`,
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        mimeType: 'video/mp4',
        provider: 'xiaohongshu',
      });
    } else {
      mediaHints.push({
        kind: 'image',
        url: staticUrl,
        alt: `图片 ${i + 1}`,
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        provider: 'xiaohongshu',
      });
    }
  }

  return { metaHints, mediaHints };
}

export function buildStateExtractorScript(spec: SiteCaptureSpec, maxMediaHints = 200): string {
  const config: StateExtractorConfig = {
    extractorId: spec.stateExtractorId,
    maxMediaHints,
  };
  return `(${runPageStateExtractor.toString()})(document, window, ${JSON.stringify(config)})`;
}
