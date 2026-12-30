import {
  DESKTOP_CAPTURE_OPTIONS,
  buildStateExtractorScript,
  isCleanMediaCandidateUrl,
  mergeCapturedHints,
  pickBestCleanMedia,
  type CleanMediaCandidate,
  type ExtractedPageState,
  type TrafficScrollSummary,
} from '@clipopo/capture-engine';
import type { LoggerPort } from '@clipopo/core';
import type { ScrollPreset, SiteSpec } from '@clipopo/shared';
import { BrowserWindow, type Session } from 'electron';
import { CLIP_PARTITION, registerClipBeforeRequestObserver } from './clip-session.js';
import { installCaptureNavigationGuard } from './navigation-guard.js';

export { mergeCapturedHints };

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
      disableDialogs: true,
    },
  });
  installCaptureNavigationGuard(win.webContents, logger);
  return win;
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
