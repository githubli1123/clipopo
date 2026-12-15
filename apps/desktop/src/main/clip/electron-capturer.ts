import {
  DESKTOP_CAPTURE_OPTIONS,
  buildLazyScrollScript,
  buildSnapshotScript,
} from '@clipopo/capture-engine';
import type { LoggerPort } from '@clipopo/core';
import {
  CaptureMediaHintSchema,
  CaptureMetaHintsSchema,
  type CaptureMediaHint,
  type CaptureMetaHints,
  type CaptureProfile,
} from '@clipopo/shared';
import { BrowserWindow, session, type Session } from 'electron';
import { isSafeExternalUrl } from './capturer-security.js';
import {
  buildImageFetchAttempts,
  CLIPOPO_REFERER_HEADER,
  rewriteClipRefererHeaders,
} from './image-fetch-policy.js';

const guardedSessions = new WeakSet<Session>();

function ensureClipSessionGuards(clipSes: Session, logger: LoggerPort): void {
  if (guardedSessions.has(clipSes)) {
    return;
  }
  guardedSessions.add(clipSes);
  clipSes.on('will-download', (_event, item) => {
    logger.warn('blocked download in clip session', { url: item.getURL() });
    item.cancel();
  });
  clipSes.webRequest.onBeforeSendHeaders((details, callback) => {
    callback({ requestHeaders: rewriteClipRefererHeaders(details.requestHeaders) });
  });
}

const CLIP_PARTITION = 'persist:webclip';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';
const CHALLENGE_TITLE_RE = /请稍候|安全验证|Attention Required|Just a moment|请完成安全验证/i;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

export interface CapturedPage {
  readonly html: string;
  readonly finalUrl: string;
  readonly captureProfile?: CaptureProfile;
  readonly metaHints?: CaptureMetaHints;
  readonly mediaHints?: readonly CaptureMediaHint[];
}

export interface FetchedImageBytes {
  readonly data: Uint8Array;
  readonly mimeType: string;
}

export interface PageCapturer {
  capture(url: string): Promise<CapturedPage>;
}

export interface ImageFetcher {
  fetchImage(url: string, refererUrl?: string): Promise<FetchedImageBytes | null>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForReady(win: BrowserWindow, timeoutMs = 15_000): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (win.isDestroyed()) {
      return false;
    }
    try {
      const ready = (await win.webContents.executeJavaScript(
        "document.readyState === 'complete' || document.readyState === 'interactive'",
      )) as unknown;
      if (ready === true) {
        return true;
      }
    } catch {
      // Navigation still settling
    }
    await sleep(400);
  }
  return false;
}

async function detectChallengeState(win: BrowserWindow): Promise<boolean> {
  try {
    const raw = (await win.webContents.executeJavaScript(
      `JSON.stringify({
        title: document.title || '',
        cf: /challenge-platform|cdn-cgi\\/chl|turnstile|cf-chl/i.test(document.documentElement.innerHTML)
      })`,
    )) as unknown;
    if (typeof raw !== 'string') {
      return false;
    }
    const parsed = JSON.parse(raw) as { title?: unknown; cf?: unknown };
    return (
      parsed.cf === true ||
      (typeof parsed.title === 'string' && CHALLENGE_TITLE_RE.test(parsed.title))
    );
  } catch {
    return false;
  }
}

async function waitForChallengePass(
  win: BrowserWindow,
  logger: LoggerPort,
  timeoutMs = 180_000,
): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await sleep(2_000);
    if (win.isDestroyed()) {
      return false;
    }
    const stillChallenge = await detectChallengeState(win);
    if (!stillChallenge) {
      return true;
    }
    logger.info('waiting for user challenge verification', {
      elapsedSec: Math.floor((Date.now() - started) / 1000),
    });
  }
  return false;
}

async function loadWithProxyFallback(
  win: BrowserWindow,
  pageUrl: string,
  logger: LoggerPort,
): Promise<void> {
  const ses = session.fromPartition(CLIP_PARTITION);
  for (const mode of ['system', 'direct'] as const) {
    try {
      await ses.setProxy({ mode });
    } catch {
      // Proxy override unsupported in current environment
    }
    let loadFailed = false;
    try {
      await win.loadURL(pageUrl);
    } catch (error: unknown) {
      loadFailed = true;
      logger.warn('clip window loadURL warning', { mode, error });
    }
    if (win.isDestroyed()) {
      return;
    }
    if (loadFailed) {
      continue;
    }
    await waitForReady(win, 15_000);
    await sleep(1_500);
    const hasContent = (await win.webContents
      .executeJavaScript(
        'Boolean(document.body && (document.body.children.length > 0 || document.body.innerText.length > 0))',
      )
      .catch(() => false)) as unknown;
    if (hasContent === true) {
      return;
    }
  }
}

function parseCollectedSnapshot(collected: unknown, finalUrl: string): CapturedPage {
  if (
    !collected ||
    typeof collected !== 'object' ||
    typeof (collected as { html?: unknown }).html !== 'string'
  ) {
    throw new Error('Failed to capture DOM from target page');
  }
  const obj = collected as {
    html: string;
    metaHints?: unknown;
    mediaHints?: unknown;
  };
  const metaParsed = CaptureMetaHintsSchema.safeParse(obj.metaHints);
  const mediaHints: CaptureMediaHint[] = [];
  if (Array.isArray(obj.mediaHints)) {
    for (const item of obj.mediaHints) {
      const parsed = CaptureMediaHintSchema.safeParse(item);
      if (parsed.success) {
        mediaHints.push(parsed.data);
      }
    }
  }

  return {
    html: obj.html,
    finalUrl,
    captureProfile: 'desktop',
    metaHints: metaParsed.success ? metaParsed.data : undefined,
    mediaHints: mediaHints.length > 0 ? mediaHints : undefined,
  };
}

export function createElectronCapturer(logger: LoggerPort): {
  readonly capturer: PageCapturer;
  readonly imageFetcher: ImageFetcher;
} {
  const lazyScrollScript = buildLazyScrollScript(DESKTOP_CAPTURE_OPTIONS);
  const snapshotScript = buildSnapshotScript(DESKTOP_CAPTURE_OPTIONS);

  const capturer: PageCapturer = {
    async capture(pageUrl: string): Promise<CapturedPage> {
      if (!isSafeExternalUrl(pageUrl)) {
        throw new Error('Blocked unsafe clip URL');
      }
      const clipSes = session.fromPartition(CLIP_PARTITION);
      clipSes.setUserAgent(DESKTOP_UA);
      ensureClipSessionGuards(clipSes, logger);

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
      win.webContents.setUserAgent(DESKTOP_UA);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (event, navUrl) => {
        if (!isSafeExternalUrl(navUrl)) {
          logger.warn('blocked unsafe clip navigation', { navUrl });
          event.preventDefault();
        }
      });

      try {
        await loadWithProxyFallback(win, pageUrl, logger);
        if (await detectChallengeState(win)) {
          win.show();
          const passed = await waitForChallengePass(win, logger);
          if (!passed) {
            throw new Error('Security verification timed out or window closed');
          }
        }

        await win.webContents.executeJavaScript(lazyScrollScript).catch(() => false);
        const collected = (await win.webContents.executeJavaScript(snapshotScript)) as unknown;
        const finalUrl = win.webContents.getURL() || pageUrl;
        return parseCollectedSnapshot(collected, finalUrl);
      } finally {
        if (!win.isDestroyed()) {
          win.destroy();
        }
        await clipSes.setProxy({ mode: 'system' }).catch(() => undefined);
      }
    },
  };

  const imageFetcher: ImageFetcher = {
    async fetchImage(imageUrl: string, refererUrl?: string): Promise<FetchedImageBytes | null> {
      if (!isSafeExternalUrl(imageUrl)) {
        logger.warn('blocked unsafe image url', { imageUrl });
        return null;
      }
      const clipSes = session.fromPartition(CLIP_PARTITION);
      clipSes.setUserAgent(DESKTOP_UA);
      ensureClipSessionGuards(clipSes, logger);

      for (const attempt of buildImageFetchAttempts(refererUrl)) {
        try {
          const resp = await clipSes.fetch(imageUrl, {
            credentials: attempt.credentials,
            headers: {
              [CLIPOPO_REFERER_HEADER]: attempt.referer,
            },
            signal: AbortSignal.timeout(20_000),
          });
          if (!resp.ok) {
            continue;
          }
          const mimeType = resp.headers.get('content-type')?.split(';')[0]?.trim() || 'image/png';
          if (mimeType && !/^(image\/|application\/octet-stream|binary)/i.test(mimeType)) {
            continue;
          }
          const data = new Uint8Array(await resp.arrayBuffer());
          if (data.byteLength === 0 || data.byteLength > MAX_IMAGE_BYTES) {
            continue;
          }
          return { data, mimeType };
        } catch {
          // Retry with next referer/credentials attempt on next iteration
        }
      }
      return null;
    },
  };

  return { capturer, imageFetcher };
}
