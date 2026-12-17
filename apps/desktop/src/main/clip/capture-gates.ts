import {
  buildDismissModalScript,
  buildProbeScript,
  type PageProbeResult,
} from '@clipopo/capture-engine';
import type { LoggerPort } from '@clipopo/core';
import { throwAppError, type SiteSpec } from '@clipopo/shared';
import {
  DEFAULT_GATE_TIMINGS,
  getDefaultSiteSpecs,
  isLoginLandingPath,
  matchSiteSpecForCapture,
} from '@clipopo/site-specs';
import type { BrowserWindow } from 'electron';
import type { ClipProgressEvent } from '../../shared/ipc.js';
import { isSafeExternalUrl } from './capturer-security.js';

export interface GateWaitOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (event: ClipProgressEvent) => void;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throwAppError('FORBIDDEN', '剪藏已取消', { retryable: true });
  }
}

export async function waitForInitialDocument(
  win: BrowserWindow,
  timeoutMs = DEFAULT_GATE_TIMINGS.initialDocumentTimeoutMs,
): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (win.isDestroyed()) return false;
    try {
      const ready = (await win.webContents.executeJavaScript(
        "Boolean(document.body && (document.body.children.length > 0 || document.body.innerText.trim().length > 0)) && (document.readyState === 'complete' || document.readyState === 'interactive')",
      )) as unknown;
      if (ready === true) return true;
    } catch {
      // Navigation or redirect still settling
    }
    await sleep(350);
  }
  return false;
}

async function runProbe(
  win: BrowserWindow,
  spec: SiteSpec,
  allowTransientWait: boolean,
): Promise<PageProbeResult | null> {
  if (win.isDestroyed()) return null;
  try {
    const res = (await win.webContents.executeJavaScript(
      buildProbeScript(spec, { allowTransientWait }),
    )) as unknown;
    return res && typeof res === 'object' ? (res as PageProbeResult) : null;
  } catch {
    return null;
  }
}

function isLoginLandingUrl(rawUrl: string, extraPrefixes?: readonly string[]): boolean {
  try {
    return isLoginLandingPath(new URL(rawUrl).pathname, extraPrefixes);
  } catch {
    return true;
  }
}

function sameTargetPath(a: string, b: string): boolean {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return ua.hostname === ub.hostname && ua.pathname === ub.pathname;
  } catch {
    return false;
  }
}

function pickIntendedTarget(
  currentTarget: string,
  probe: PageProbeResult | null,
  spec: SiteSpec,
): string {
  const next = probe?.redirectTargetUrl;
  if (
    next &&
    isSafeExternalUrl(next) &&
    !isLoginLandingUrl(next, spec.gates?.hardLoginPathPrefixes)
  ) {
    return next;
  }
  return currentTarget;
}

async function waitForHumanGatePass(params: {
  readonly win: BrowserWindow;
  readonly initialSpec: SiteSpec;
  readonly siteSpecs: readonly SiteSpec[];
  readonly gateKind: 'login_wall' | 'challenge';
  readonly intendedTargetUrl: string;
  readonly options?: GateWaitOptions;
  readonly logger: LoggerPort;
}): Promise<string> {
  const { win, initialSpec, siteSpecs, gateKind, options, logger } = params;
  let targetUrl = params.intendedTargetUrl;
  const actionLabel = gateKind === 'challenge' ? '安全验证' : '登录';

  if (!win.isDestroyed()) {
    win.setTitle(`请完成${initialSpec.label}${actionLabel} — Clipopo`);
    win.show();
    win.focus();
  }
  options?.onProgress?.({
    stage: 'waiting_user',
    message: `请在弹出的窗口中完成${initialSpec.label}${actionLabel}，完成后将自动继续剪藏`,
    gateKind,
    siteLabel: initialSpec.label,
  });

  const started = Date.now();
  let returnedToTarget = false;
  while (Date.now() - started < DEFAULT_GATE_TIMINGS.humanGateTimeoutMs) {
    await sleep(DEFAULT_GATE_TIMINGS.humanGatePollMs);
    assertNotAborted(options?.signal);
    if (win.isDestroyed()) {
      throwAppError('FORBIDDEN', '登录或验证窗口已关闭，剪藏已中止', { retryable: true });
    }

    const currentUrl = win.webContents.getURL() || targetUrl;
    const spec = matchSiteSpecForCapture(currentUrl, siteSpecs);
    const probe = await runProbe(win, spec, false);
    targetUrl = pickIntendedTarget(targetUrl, probe, spec);

    if (probe?.contentReady) {
      if (probe.gate?.kind === 'soft_modal') {
        await win.webContents.executeJavaScript(buildDismissModalScript(spec)).catch(() => 0);
      }
      if (!win.isDestroyed()) win.hide();
      return targetUrl;
    }

    if (probe && !probe.gate && !returnedToTarget && !sameTargetPath(currentUrl, targetUrl)) {
      returnedToTarget = true;
      logger.info('post-gate navigation landed away from target, returning to targetUrl', {
        currentUrl,
        targetUrl,
      });
      await win.loadURL(targetUrl).catch(() => undefined);
      await waitForInitialDocument(win, DEFAULT_GATE_TIMINGS.initialDocumentTimeoutMs);
    }
  }

  throwAppError('FORBIDDEN', '等待登录或安全验证超时，剪藏已中止', { retryable: true });
}

export async function settleAndBypassGates(
  win: BrowserWindow,
  pageUrl: string,
  options: GateWaitOptions | undefined,
  logger: LoggerPort,
  siteSpecs: readonly SiteSpec[] = getDefaultSiteSpecs(),
): Promise<SiteSpec> {
  const settleStarted = Date.now();
  let intendedTargetUrl = pageUrl;
  let spec = matchSiteSpecForCapture(pageUrl, siteSpecs);

  for (let i = 0; i < DEFAULT_GATE_TIMINGS.settleMaxAttempts; i++) {
    assertNotAborted(options?.signal);
    if (win.isDestroyed()) {
      throwAppError('FORBIDDEN', '采集窗口已关闭，剪藏已中止', { retryable: true });
    }

    const currentUrl = win.webContents.getURL() || pageUrl;
    spec = matchSiteSpecForCapture(currentUrl, siteSpecs);
    const transientGraceMs =
      spec.capture?.transientGraceMs ?? DEFAULT_GATE_TIMINGS.defaultTransientGraceMs;
    const allowTransientWait = Date.now() - settleStarted < transientGraceMs;
    const probe = await runProbe(win, spec, allowTransientWait);
    intendedTargetUrl = pickIntendedTarget(intendedTargetUrl, probe, spec);

    if (probe?.contentReady) {
      if (probe.gate?.kind === 'soft_modal') {
        await win.webContents.executeJavaScript(buildDismissModalScript(spec)).catch(() => 0);
        await sleep(250);
      }
      return spec;
    }

    if (probe?.gate?.kind === 'challenge' || probe?.gate?.kind === 'login_wall') {
      intendedTargetUrl = await waitForHumanGatePass({
        win,
        initialSpec: spec,
        siteSpecs,
        gateKind: probe.gate.kind,
        intendedTargetUrl,
        options,
        logger,
      });
      return matchSiteSpecForCapture(win.webContents.getURL() || intendedTargetUrl, siteSpecs);
    }

    await sleep(DEFAULT_GATE_TIMINGS.settlePollMs);
  }

  const finalProbe = await runProbe(win, spec, false);
  if (
    finalProbe &&
    !finalProbe.contentReady &&
    (finalProbe.gate?.kind === 'login_wall' || finalProbe.gate?.kind === 'challenge')
  ) {
    throwAppError('FORBIDDEN', '页面仍处于登录或安全验证拦截状态，已中止剪藏', {
      retryable: true,
    });
  }
  return spec;
}
