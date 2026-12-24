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
  /**
   * 人机校验联动回调（由采集管线注入，内部打开内置浏览器验证标签并等待）。
   * 缺省时退回"显示采集窗口"的旧行为，保证未接线路径可用。
   */
  readonly onChallenge?: () => Promise<void>;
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

/** 门禁/快照硬闸等待人工过验证时的轮询与超时参数。 */
const CHALLENGE_WAIT_TIMEOUT_MS = DEFAULT_GATE_TIMINGS.humanGateTimeoutMs;
const CHALLENGE_WAIT_POLL_MS = DEFAULT_GATE_TIMINGS.humanGatePollMs;
const RELOAD_EVERY_N_POLLS = 3;

/**
 * 剪藏遇到人机校验时的等待循环（弹窗动作由调用方注入的 onChallenge 完成）：
 * 隐藏采集窗按固定节奏重载目标页并探测——用户在内置浏览器弹出的标签里点完
 * 验证后，cf_clearance 写入共享的 persist:webclip 分区，采集窗重载即放行；
 * 正文就绪即返回；超时/用户取消才抛可重试错误。
 */
export async function waitForChallengeHumanPass(params: {
  readonly win: BrowserWindow;
  readonly targetUrl: string;
  readonly siteSpecs: readonly SiteSpec[];
  readonly options?: GateWaitOptions;
  readonly logger: LoggerPort;
}): Promise<void> {
  const { win, targetUrl, siteSpecs, options, logger } = params;

  options?.onProgress?.({
    stage: 'waiting_user',
    message: '检测到人机校验，已在内置浏览器中打开该页面，请完成验证，完成后自动继续剪藏',
    gateKind: 'challenge',
    siteLabel: '当前网站',
  });
  logger.info('challenge detected during capture; waiting for human verification');

  const spec = matchSiteSpecForCapture(targetUrl, siteSpecs);
  const started = Date.now();
  let pollCount = 0;
  for (;;) {
    await sleep(CHALLENGE_WAIT_POLL_MS);
    assertNotAborted(options?.signal);
    if (win.isDestroyed()) {
      throwAppError('FORBIDDEN', '剪藏窗口已关闭，剪藏已中止', { retryable: true });
    }
    pollCount += 1;

    // 采集隐藏窗定期重载目标页并探测：共享分区的通行证生效即视为通过
    if (pollCount % RELOAD_EVERY_N_POLLS === 1) {
      await win.webContents.loadURL(targetUrl).catch(() => undefined);
    }
    const probe = await runProbe(win, spec, false);
    if (probe?.contentReady && probe.gate === null) {
      return;
    }
    if (probe && !probe.gate && probe.hasBodyContent) {
      return;
    }
    if (probe?.gate?.kind === 'soft_modal') {
      // 等待期出现软弹窗（如站点公告）先关闭再继续探测，避免死等
      await win.webContents.executeJavaScript(buildDismissModalScript(spec)).catch(() => 0);
    }

    if (Date.now() - started > CHALLENGE_WAIT_TIMEOUT_MS) {
      throwAppError('FORBIDDEN', '等待安全验证超时，剪藏已中止', { retryable: true });
    }
  }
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

  if (gateKind === 'challenge') {
    // 人机校验：由采集管线注入的 onChallenge 统一处理（打开内置浏览器验证标签
    // 并等待通过，含风控 Cookie 清理与计数）；未注入时退回旧行为。
    if (options?.onChallenge) {
      await options.onChallenge();
      return targetUrl;
    }
    await waitForChallengeHumanPass({
      win,
      targetUrl,
      siteSpecs,
      options,
      logger,
    });
    return targetUrl;
  }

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
