import {
  DESKTOP_CAPTURE_OPTIONS,
  buildProbeScript,
  buildSnapshotScript,
  buildStateExtractorScript,
  detectChallengeSignature,
  isCapturedSnapshotEmptyShell,
  isCaptureLoginLandingPath,
  mergeCapturedHints,
  type ExtractedPageState,
  type PageProbeResult,
  type RawCapturedSnapshot,
} from '@clipopo/capture-engine';
import type { LoggerPort } from '@clipopo/core';
import { throwAppError, type SiteSpec } from '@clipopo/shared';
import { getDefaultSiteSpecs, matchSiteSpecForCapture } from '@clipopo/site-specs';
import type { BrowserTabRecord } from '../browser/browser-types.js';
import { isXiaohongshuShare, xiaohongshuNoteId } from '../browser/xiaohongshu-redirect.js';
import { isSafeExternalUrl } from './capturer-security.js';
import type { CapturedPage } from './electron-capturer.js';

const snapshotScript = buildSnapshotScript(DESKTOP_CAPTURE_OPTIONS);

function matchesArticle(
  target: string,
  current: string,
  redirect: BrowserTabRecord['xiaohongshuRedirect'],
): boolean {
  if (!isSafeExternalUrl(current)) return false;
  const expected = new URL(target);
  const actual = new URL(current);
  if (isXiaohongshuShare(target))
    return redirect?.source === expected.href && xiaohongshuNoteId(actual) === redirect.noteId;
  if (
    expected.origin !== actual.origin ||
    expected.search !== actual.search ||
    actual.username ||
    actual.password
  )
    return false;
  if (expected.pathname === actual.pathname) return true;
  // Discourse replaces the slug and updates the post number while reading a topic.
  if (actual.hostname !== 'linux.do') return false;
  const topic = /^\/t\/[^/]+\/(\d+)(?:\/\d+)?\/?$/;
  const id = topic.exec(expected.pathname)?.[1];
  return !!id && topic.exec(actual.pathname)?.[1] === id;
}

interface PageRead {
  probe: PageProbeResult;
  snapshot?: RawCapturedSnapshot;
  state?: ExtractedPageState;
}

export async function readVerificationPage(
  tab: BrowserTabRecord,
  url: string,
  specs: readonly SiteSpec[],
  logger: LoggerPort,
): Promise<CapturedPage> {
  const wc = tab.view.webContents;
  const mainStatus = tab.mainStatus;
  const refuse = (reason: string, message: string): never => {
    logger.info('verification page unavailable', { reason, mainStatus });
    throwAppError('INVALID_INPUT', message);
  };
  const wrongPage = '验证标签已离开原文，请重新打开网页，看到正文后再继续采集。';
  const notReady = '还没读到正文，请重新打开网页，等正文显示后再继续采集。';
  const finalUrl = wc.isDestroyed() ? '' : wc.getURL();
  if (!matchesArticle(url, finalUrl, tab.xiaohongshuRedirect)) return refuse('target', wrongPage);
  const spec = matchSiteSpecForCapture(finalUrl, specs.length ? specs : getDefaultSiteSpecs());
  if (
    !mainStatus ||
    mainStatus < 200 ||
    mainStatus >= 300 ||
    wc.isLoadingMainFrame() ||
    isCaptureLoginLandingPath(new URL(finalUrl).pathname, spec.gates?.hardLoginPathPrefixes)
  )
    return refuse('navigation', notReady);

  // Probe and copy in one turn of the same document. No navigation or scrolling.
  const script = `(() => {
    if (location.href !== ${JSON.stringify(finalUrl)}) return null;
    const probe = ${buildProbeScript(spec)};
    if (probe.gate || !probe.contentReady || !probe.hasBodyContent) return { probe };
    return { probe, snapshot: ${snapshotScript},
      state: ${buildStateExtractorScript(spec, DESKTOP_CAPTURE_OPTIONS.maxMediaHints)} };
  })()`;
  let timer: NodeJS.Timeout | undefined;
  let result;
  try {
    result = await Promise.race([
      wc.mainFrame.executeJavaScript(script) as Promise<PageRead | null>,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 5000);
      }),
    ]);
  } catch {
    return refuse('read', '未能读取验证标签，请重新打开网页后再试。');
  } finally {
    clearTimeout(timer);
  }
  if (
    wc.isDestroyed() ||
    wc.getURL() !== finalUrl ||
    wc.isLoadingMainFrame() ||
    tab.mainStatus !== mainStatus
  )
    return refuse('changed', wrongPage);
  if (!result || result.probe?.url !== finalUrl) return refuse('read', notReady);
  const { probe, snapshot, state } = result;
  if (
    probe.gate ||
    !probe.contentReady ||
    !probe.hasBodyContent ||
    typeof snapshot?.html !== 'string'
  )
    return refuse(probe.gate?.kind ?? 'empty', notReady);
  const page = mergeCapturedHints(snapshot, state ?? null, finalUrl);
  if (
    detectChallengeSignature(page.html, probe.title) ||
    isCapturedSnapshotEmptyShell(page.html, page.mediaHints?.length ?? 0)
  )
    return refuse('snapshot', notReady);
  logger.info('verification page captured', {
    mainStatus,
    specId: spec.id,
    mediaHintsCount: page.mediaHints?.length ?? 0,
  });
  return page;
}
