import { isCleanMediaCandidateUrl } from './clean-media-sniffer.js';

export interface DouyinPageStreams {
  readonly title?: string;
  readonly poster?: string;
  readonly muxedVideoUrls: readonly string[];
  readonly dashPair?: { readonly videoUrl: string; readonly audioUrl: string };
}

type JsonRecord = Record<string, unknown>;

const MAX_VISIT_NODES = 5000;

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function safeParseJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    try {
      return JSON.parse(decodeURIComponent(trimmed)) as unknown;
    } catch {
      return null;
    }
  }
}

function decodeMaybeBase64Url(raw: unknown): string | undefined {
  const s = asString(raw);
  if (!s) return undefined;
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('aHR0c')) {
    try {
      const decoded = Buffer.from(s, 'base64').toString('utf8').trim();
      return /^https?:\/\//i.test(decoded) ? decoded : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function isValidHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host !== 'localhost' && host !== '127.0.0.1' && host !== '::1';
  } catch {
    return false;
  }
}

function pushUniqueValidUrl(
  target: string[],
  seen: Set<string>,
  raw: unknown,
  mediaOnly: boolean,
): void {
  const url = decodeMaybeBase64Url(raw);
  if (!url || seen.has(url)) return;
  if (mediaOnly ? !isCleanMediaCandidateUrl(url) : !isValidHttpUrl(url)) return;
  seen.add(url);
  target.push(url);
}

function extractUrlList(value: unknown, mediaOnly = true): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  if (isRecord(value)) {
    const list = value.url_list ?? value.urlList;
    if (Array.isArray(list)) {
      for (const item of list) pushUniqueValidUrl(out, seen, item, mediaOnly);
    }
    pushUniqueValidUrl(out, seen, value.main_url ?? value.mainUrl, mediaOnly);
    pushUniqueValidUrl(out, seen, value.backup_url ?? value.backupUrl, mediaOnly);
  } else if (Array.isArray(value)) {
    for (const item of value) pushUniqueValidUrl(out, seen, item, mediaOnly);
  }
  return out;
}

function extractFirstCoverUrl(video: JsonRecord): string | undefined {
  for (const key of ['cover', 'origin_cover', 'originCover', 'dynamic_cover']) {
    const urls = extractUrlList(video[key], false);
    if (urls[0]) return urls[0];
  }
  return undefined;
}

function extractDynamicDashPair(
  video: JsonRecord,
): { readonly videoUrl: string; readonly audioUrl: string } | undefined {
  const rawModel = video.video_model ?? video.videoModel;
  const modelObj =
    typeof rawModel === 'string' ? safeParseJson(rawModel) : isRecord(rawModel) ? rawModel : null;
  if (!isRecord(modelObj)) return undefined;
  const dyn = modelObj.dynamic_video ?? modelObj.dynamicVideo;
  if (!isRecord(dyn)) return undefined;

  const dynVideos = Array.isArray(dyn.dynamic_video_list ?? dyn.dynamicVideoList)
    ? ((dyn.dynamic_video_list ?? dyn.dynamicVideoList) as unknown[])
    : [];
  const dynAudios = Array.isArray(dyn.dynamic_audio_list ?? dyn.dynamicAudioList)
    ? ((dyn.dynamic_audio_list ?? dyn.dynamicAudioList) as unknown[])
    : [];

  let videoUrl: string | undefined;
  for (const item of dynVideos) {
    if (!isRecord(item)) continue;
    const candidate =
      decodeMaybeBase64Url(item.main_url ?? item.mainUrl) ??
      decodeMaybeBase64Url(item.backup_url ?? item.backupUrl);
    if (candidate && isCleanMediaCandidateUrl(candidate)) {
      videoUrl = candidate;
      break;
    }
  }
  let audioUrl: string | undefined;
  for (const item of dynAudios) {
    if (!isRecord(item)) continue;
    const candidate =
      decodeMaybeBase64Url(item.main_url ?? item.mainUrl) ??
      decodeMaybeBase64Url(item.backup_url ?? item.backupUrl);
    if (candidate && isCleanMediaCandidateUrl(candidate)) {
      audioUrl = candidate;
      break;
    }
  }
  return videoUrl && audioUrl ? { videoUrl, audioUrl } : undefined;
}

function extractBitRateAudioUrl(video: JsonRecord): string | undefined {
  const list = video.bit_rate_audio ?? video.bitRateAudio;
  if (!Array.isArray(list)) return undefined;
  for (const item of list) {
    if (!isRecord(item)) continue;
    const meta = item.audio_meta ?? item.audioMeta;
    const urls = isRecord(meta) ? extractUrlList(meta.url_list ?? meta.urlList) : [];
    if (urls[0]) return urls[0];
    const direct = extractUrlList(item.url_list ?? item.urlList);
    if (direct[0]) return direct[0];
  }
  return undefined;
}

function collectMuxedAndRawVideoUrls(video: JsonRecord): {
  readonly muxed: string[];
  readonly allVideo: string[];
} {
  const allVideo: string[] = [];
  const muxed: string[] = [];
  const seenAll = new Set<string>();
  const seenMuxed = new Set<string>();

  const pushVideo = (rawUrl: string): void => {
    const candidate = isCleanMediaCandidateUrl(rawUrl);
    if (!candidate || candidate.kind === 'audio') return;
    if (!seenAll.has(candidate.url)) {
      seenAll.add(candidate.url);
      allVideo.push(candidate.url);
    }
    if (candidate.kind === 'mp4' && !seenMuxed.has(candidate.url)) {
      seenMuxed.add(candidate.url);
      muxed.push(candidate.url);
    }
  };

  for (const u of extractUrlList(video.play_addr ?? video.playAddr)) {
    pushVideo(u);
  }
  const bitRates = video.bit_rate ?? video.bitRate;
  if (Array.isArray(bitRates)) {
    for (const br of bitRates) {
      if (!isRecord(br)) continue;
      for (const u of extractUrlList(br.play_addr ?? br.playAddr)) {
        pushVideo(u);
      }
    }
  }
  return { muxed, allVideo };
}

function findAwemeCandidate(root: unknown, targetVideoId?: string): JsonRecord | null {
  const queue: unknown[] = [root];
  const visited = new Set<object>();
  let firstAweme: JsonRecord | null = null;
  let nodes = 0;

  while (queue.length > 0 && nodes < MAX_VISIT_NODES) {
    const current = queue.shift();
    nodes++;
    if (!current || typeof current !== 'object') continue;
    if (visited.has(current)) continue;
    visited.add(current);

    if (Array.isArray(current)) {
      for (const item of current) queue.push(item);
      continue;
    }

    const rec = current as JsonRecord;
    const awemeId = asString(rec.aweme_id ?? rec.awemeId);
    const hasVideo = isRecord(rec.video);
    if (hasVideo && awemeId) {
      if (targetVideoId && awemeId === targetVideoId) return rec;
      if (!firstAweme) firstAweme = rec;
    } else if (
      hasVideo &&
      !firstAweme &&
      isRecord(rec.video) &&
      ('play_addr' in rec.video ||
        'playAddr' in rec.video ||
        'video_model' in rec.video ||
        'videoModel' in rec.video)
    ) {
      firstAweme = rec;
    }

    for (const value of Object.values(rec)) {
      if (value && typeof value === 'object') {
        queue.push(value);
      }
    }
  }
  return firstAweme;
}

export function extractDouyinStreamsFromJson(
  rawJson: string,
  targetVideoId?: string,
): DouyinPageStreams {
  const parsed = safeParseJson(rawJson);
  if (!parsed) {
    return { muxedVideoUrls: [] };
  }
  const aweme = findAwemeCandidate(parsed, targetVideoId);
  if (!aweme || !isRecord(aweme.video)) {
    return { muxedVideoUrls: [] };
  }
  const video = aweme.video;
  const title = asString(aweme.desc);
  const poster = extractFirstCoverUrl(video);
  const { muxed, allVideo } = collectMuxedAndRawVideoUrls(video);

  let dashPair = extractDynamicDashPair(video);
  if (!dashPair) {
    const audioUrl = extractBitRateAudioUrl(video);
    if (audioUrl && allVideo[0]) {
      dashPair = { videoUrl: allVideo[0], audioUrl };
    }
  }

  return {
    ...(title ? { title } : {}),
    ...(poster ? { poster } : {}),
    muxedVideoUrls: muxed.slice(0, 6),
    ...(dashPair ? { dashPair } : {}),
  };
}

export function isGenericDouyinTitle(title: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return true;
  if (/^https?:\/\//i.test(trimmed)) return true;
  return /^(?:抖音|抖音[-—–\s]*记录美好生活|douyin)$/i.test(trimmed);
}
