import {
  DESKTOP_CAPTURE_OPTIONS,
  buildDismissModalScript,
  buildLazyScrollScript,
  buildSnapshotScript,
  buildStateExtractorScript,
  scrollOptionsForPreset,
  type ExtractedPageState,
} from '@clipopo/capture-engine';
import type { LoggerPort } from '@clipopo/core';
import {
  CaptureMediaHintSchema,
  CaptureMetaHintsSchema,
  throwAppError,
  type CaptureMediaHint,
  type CaptureMetaHints,
  type CaptureProfile,
  type SiteSpec,
} from '@clipopo/shared';
import { getDefaultSiteSpecs } from '@clipopo/site-specs';
import { BrowserWindow, type Session } from 'electron';
import {
  assertNotAborted,
  settleAndBypassGates,
  waitForInitialDocument,
  type GateWaitOptions,
} from './capture-gates.js';
import { isSafeExternalUrl } from './capturer-security.js';
import {
  isCleanMediaCandidateUrl,
  pickBestCleanMedia,
  type CleanMediaCandidate,
} from '../video/clean-media-sniffer.js';
import {
  CLIP_PARTITION,
  createClipImageFetcher,
  ensureClipSession,
  registerClipBeforeRequestObserver,
  type FetchedImageBytes,
  type ImageFetcher,
  type MediaFetchOptions,
} from './clip-session.js';

export type { FetchedImageBytes, ImageFetcher, MediaFetchOptions };

export interface CapturedPage {
  readonly html: string;
  readonly finalUrl: string;
  readonly captureProfile?: CaptureProfile;
  readonly metaHints?: CaptureMetaHints;
  readonly mediaHints?: readonly CaptureMediaHint[];
  readonly screenshotPng?: Uint8Array;
}

export interface PageCaptureRunOptions extends GateWaitOptions {
  readonly captureScreenshot?: boolean;
}

export interface PageCapturer {
  capture(url: string, options?: PageCaptureRunOptions): Promise<CapturedPage>;
}

async function loadWithProxyFallback(
  win: BrowserWindow,
  ses: Session,
  pageUrl: string,
  logger: LoggerPort,
  signal?: AbortSignal,
): Promise<'system' | 'direct'> {
  for (const mode of ['system', 'direct'] as const) {
    assertNotAborted(signal);
    await ses.setProxy({ mode }).catch(() => undefined);
    let loadFailed = false;
    try {
      await win.loadURL(pageUrl);
    } catch (error: unknown) {
      loadFailed = true;
      logger.warn('clip window loadURL warning', { mode, error });
    }
    if (win.isDestroyed() || signal?.aborted) return mode;
    if (loadFailed) continue;
    if (await waitForInitialDocument(win, 12_000)) return mode;
  }
  return 'direct';
}

function mergeHints(
  domSnap: { html: string; metaHints?: unknown; mediaHints?: unknown },
  stateSnap: ExtractedPageState | null,
  finalUrl: string,
): CapturedPage {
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

export function createElectronCapturer(
  logger: LoggerPort,
  capturerOptions?: { readonly getSiteSpecs?: () => readonly SiteSpec[] },
): {
  readonly capturer: PageCapturer;
  readonly imageFetcher: ImageFetcher;
} {
  const snapshotScript = buildSnapshotScript(DESKTOP_CAPTURE_OPTIONS);
  const imageFetcher = createClipImageFetcher(logger);

  const capturer: PageCapturer = {
    async capture(pageUrl: string, options?: PageCaptureRunOptions): Promise<CapturedPage> {
      if (!isSafeExternalUrl(pageUrl)) {
        throwAppError('INVALID_INPUT', 'Blocked unsafe clip URL', { retryable: false });
      }
      assertNotAborted(options?.signal);

      const { session: clipSes, userAgent } = ensureClipSession(logger);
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
      win.webContents.setUserAgent(userAgent);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (event, navUrl) => {
        if (!isSafeExternalUrl(navUrl)) {
          logger.warn('blocked unsafe clip navigation', { navUrl });
          event.preventDefault();
        }
      });

      const sniffedVideos: CleanMediaCandidate[] = [];
      const seenSniffed = new Set<string>();
      const unsubSniff = registerClipBeforeRequestObserver(
        clipSes,
        win.webContents.id,
        (reqUrl) => {
          const candidate = isCleanMediaCandidateUrl(reqUrl);
          if (!candidate || candidate.kind === 'audio' || seenSniffed.has(candidate.url)) return;
          seenSniffed.add(candidate.url);
          sniffedVideos.push(candidate);
        },
      );

      const onAbort = (): void => {
        if (!win.isDestroyed()) win.destroy();
      };
      options?.signal?.addEventListener('abort', onAbort, { once: true });

      try {
        options?.onProgress?.({ stage: 'loading', message: '正在打开页面并等待正文就绪...' });
        const proxyMode = await loadWithProxyFallback(
          win,
          clipSes,
          pageUrl,
          logger,
          options?.signal,
        );
        const configuredSpecs = capturerOptions?.getSiteSpecs?.();
        const activeSpecs =
          configuredSpecs && configuredSpecs.length > 0 ? configuredSpecs : getDefaultSiteSpecs();
        const spec = await settleAndBypassGates(win, pageUrl, options, logger, activeSpecs);

        assertNotAborted(options?.signal);
        options?.onProgress?.({ stage: 'extracting', message: '正在提取图文与媒体资源...' });

        let stateSnap: ExtractedPageState | null = null;
        if (spec.capture?.stateExtractorId) {
          const rawState = (await win.webContents
            .executeJavaScript(
              buildStateExtractorScript(spec, DESKTOP_CAPTURE_OPTIONS.maxMediaHints),
            )
            .catch(() => null)) as unknown;
          if (rawState && typeof rawState === 'object') {
            stateSnap = rawState as ExtractedPageState;
          }
        }

        const scrollOpts = scrollOptionsForPreset(spec.capture?.scrollPreset ?? 'default');
        await win.webContents
          .executeJavaScript(buildLazyScrollScript({ ...DESKTOP_CAPTURE_OPTIONS, ...scrollOpts }))
          .catch(() => false);
        await win.webContents.executeJavaScript(buildDismissModalScript(spec)).catch(() => 0);

        const collected = (await win.webContents.executeJavaScript(snapshotScript)) as unknown;
        if (
          !collected ||
          typeof collected !== 'object' ||
          typeof (collected as { html?: unknown }).html !== 'string'
        ) {
          throw new Error('Failed to capture DOM from target page');
        }
        const finalUrl = win.webContents.getURL() || pageUrl;
        let screenshotPng: Uint8Array | undefined;
        if (options?.captureScreenshot && !win.isDestroyed()) {
          try {
            const shot = await win.webContents.capturePage();
            if (!shot.isEmpty()) {
              screenshotPng = new Uint8Array(shot.toPNG());
            }
          } catch (error: unknown) {
            logger.warn('failed to capture debug screenshot', { error });
          }
        }
        const merged = mergeHints(
          collected as { html: string; metaHints?: unknown; mediaHints?: unknown },
          stateSnap,
          finalUrl,
        );
        const existingHints = merged.mediaHints ? [...merged.mediaHints] : [];
        const hasVideoOrEmbed = existingHints.some((h) => h.kind === 'video' || h.kind === 'embed');
        const sniffedBest = pickBestCleanMedia(sniffedVideos).video;
        if (!hasVideoOrEmbed && sniffedBest) {
          existingHints.push({ kind: 'video', url: sniffedBest.url, role: 'content' });
        }
        const withSniffed: CapturedPage =
          existingHints.length > 0 ? { ...merged, mediaHints: existingHints } : merged;
        const result: CapturedPage = screenshotPng
          ? { ...withSniffed, screenshotPng }
          : withSniffed;
        logger.info('page capture completed', {
          initialUrl: pageUrl,
          finalUrl,
          specId: spec.id,
          proxyMode,
          mediaHintsCount: result.mediaHints?.length ?? 0,
        });
        return result;
      } finally {
        unsubSniff();
        options?.signal?.removeEventListener('abort', onAbort);
        if (!win.isDestroyed()) win.destroy();
      }
    },
  };

  return { capturer, imageFetcher };
}
