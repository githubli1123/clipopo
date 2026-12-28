import {
  DESKTOP_CAPTURE_OPTIONS,
  buildStateExtractorScript,
  type ExtractedPageState,
} from '@clipopo/capture-engine';
import type { LoggerPort } from '@clipopo/core';
import {
  CaptureMediaHintSchema,
  CaptureMetaHintsSchema,
  type CaptureMediaHint,
  type CaptureMetaHints,
  type ScrollPreset,
  type SiteSpec,
} from '@clipopo/shared';
import { BrowserWindow, type Session } from 'electron';
import {
  isCleanMediaCandidateUrl,
  pickBestCleanMedia,
  type CleanMediaCandidate,
} from '../video/clean-media-sniffer.js';
import { CLIP_PARTITION, registerClipBeforeRequestObserver } from './clip-session.js';
import { installCaptureNavigationGuard } from './navigation-guard.js';
import type { TrafficScrollSummary } from './traffic-aware-scroll.js';

export function attachCleanVideoSniffer(
  clipSes: Session,
  webContentsId: number,
): { readonly pickBestVideoUrl: () => string | undefined; readonly dispose: () => void } {
  const sniffedVideos: CleanMediaCandidate[] = [];
  const seenSniffed = new Set<string>();
  const dispose = registerClipBeforeRequestObserver(clipSes, webContentsId, (reqUrl) => {
    const candidate = isCleanMediaCandidateUrl(reqUrl);
    if (!candidate || candidate.kind === 'audio' || seenSniffed.has(candidate.url)) return;
    seenSniffed.add(candidate.url);
    sniffedVideos.push(candidate);
  });
  return {
    pickBestVideoUrl: () => pickBestCleanMedia(sniffedVideos).video?.url,
    dispose,
  };
}

export async function runSiteStateExtractor(
  win: BrowserWindow,
  spec: SiteSpec,
): Promise<ExtractedPageState | null> {
  if (!spec.capture?.stateExtractorId) return null;
  const rawState = (await win.webContents
    .executeJavaScript(buildStateExtractorScript(spec, DESKTOP_CAPTURE_OPTIONS.maxMediaHints))
    .catch(() => null)) as unknown;
  return rawState && typeof rawState === 'object' ? (rawState as ExtractedPageState) : null;
}

export function createHiddenClipWindow(logger: LoggerPort): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      partition: CLIP_PARTITION,
      backgroundThrottling: false,
    },
  });
  installCaptureNavigationGuard(win.webContents, logger);
  return win;
}

export function mergeCapturedHints(
  domSnap: { readonly html: string; readonly metaHints?: unknown; readonly mediaHints?: unknown },
  stateSnap: ExtractedPageState | null,
  finalUrl: string,
): {
  readonly html: string;
  readonly finalUrl: string;
  readonly captureProfile: 'desktop';
  readonly metaHints: CaptureMetaHints;
  readonly mediaHints?: readonly CaptureMediaHint[];
} {
  const domMetaParsed = CaptureMetaHintsSchema.safeParse(domSnap.metaHints);
  const stateMetaParsed = CaptureMetaHintsSchema.safeParse(stateSnap?.metaHints);
  const domMeta = domMetaParsed.success ? domMetaParsed.data : {};
  const stateMeta = stateMetaParsed.success ? stateMetaParsed.data : {};

  const mergedMeta: CaptureMetaHints = {
    title: stateMeta.title || domMeta.title,
    canonicalUrl: domMeta.canonicalUrl || stateMeta.canonicalUrl,
    language: domMeta.language || stateMeta.language,
    author: stateMeta.author || domMeta.author,
    published: stateMeta.published || domMeta.published,
    description: stateMeta.description || domMeta.description,
  };

  const mediaHints: CaptureMediaHint[] = [];
  const seen = new Set<string>();
  const liveUrls = new Set<string>();

  const pushUnique = (raw: unknown): void => {
    const parsed = CaptureMediaHintSchema.safeParse(raw);
    if (!parsed.success) return;
    const h = parsed.data;
    if (h.kind === 'live_photo') liveUrls.add(h.url);
    if (h.kind === 'image' && liveUrls.has(h.url)) return;
    const key = `${h.kind}:${h.url}`;
    if (seen.has(key) || mediaHints.length >= DESKTOP_CAPTURE_OPTIONS.maxMediaHints) return;
    seen.add(key);
    mediaHints.push(h);
  };

  for (const h of stateSnap?.mediaHints ?? []) pushUnique(h);
  if (Array.isArray(domSnap.mediaHints)) {
    for (const h of domSnap.mediaHints) pushUnique(h);
  }

  return {
    html: domSnap.html,
    finalUrl,
    captureProfile: 'desktop',
    metaHints: mergedMeta,
    mediaHints: mediaHints.length > 0 ? mediaHints : undefined,
  };
}

export function attachSniffedVideoHint(
  merged: ReturnType<typeof mergeCapturedHints>,
  sniffedBestUrl: string | undefined,
  screenshotJpeg: Uint8Array | undefined,
): ReturnType<typeof mergeCapturedHints> & { readonly screenshotJpeg?: Uint8Array } {
  const existingHints = merged.mediaHints ? [...merged.mediaHints] : [];
  const hasVideoOrEmbed = existingHints.some((h) => h.kind === 'video' || h.kind === 'embed');
  if (!hasVideoOrEmbed && sniffedBestUrl) {
    existingHints.push({ kind: 'video', url: sniffedBestUrl, role: 'content' });
  }
  const withSniffed = existingHints.length > 0 ? { ...merged, mediaHints: existingHints } : merged;
  return screenshotJpeg ? { ...withSniffed, screenshotJpeg } : withSniffed;
}

export function formatViewportSettleDetail(params: {
  readonly specId: string;
  readonly exitReason: string;
  readonly activeInflight: number;
  readonly visibleTextLength: number;
  readonly hasVisibleMedia: boolean;
}): string {
  return `spec=${params.specId}, exit=${params.exitReason}, inflight=${String(params.activeInflight)}, visibleChars=${String(params.visibleTextLength)}, media=${String(params.hasVisibleMedia)}`;
}

export function formatScrollSummaryDetail(
  preset: ScrollPreset,
  summary: TrafficScrollSummary,
): string {
  return `preset=${preset}, container=${summary.containerKind}, steps=${String(summary.steps)}, waves=${String(summary.waves)}, heightDelta=${String(summary.heightDelta)}, exit=${summary.exitReason}`;
}
