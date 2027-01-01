import {
  buildDismissModalScript,
  buildDomActivityScript,
  buildLightNudgeScript,
  buildProbeScript,
  buildTrafficScrollResetScript,
  buildTrafficScrollStepScript,
  createNetworkActivityTracker,
  settleViewportZero,
  type DomActivitySnapshot,
  type NetworkActivityTracker,
  type PageProbeResult,
  type SpaCaptureDriver,
  type TrafficScrollStepConfig,
  type TrafficScrollStepResult,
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
import { registerClipNetworkLifecycleObserver } from './clip-session.js';
import { VerificationRequired } from './verification-required.js';

export interface GateWaitOptions {
  readonly reportGates?: boolean;
  readonly signal?: AbortSignal;
  readonly onProgress?: (event: ClipProgressEvent) => void;
  /**
   * 人机校验联动回调（由采集管线注入，内部打开内置浏览器验证标签并等待）。
   * 缺省时退回"显示采集窗口"的旧行为，保证未接线路径可用。
   */
  readonly onChallenge?: () => Promise<void>;
  readonly isChallengeRetryRequested?: () => boolean;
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
        "Boolean(document.documentElement && document.body) && (document.readyState === 'complete' || document.readyState === 'interactive')",
      )) as unknown;
      if (ready === true) return true;
    } catch {
      // Navigation or redirect still settling
    }
    await sleep(250);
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

const CHALLENGE_WAIT_TIMEOUT_MS = DEFAULT_GATE_TIMINGS.humanGateTimeoutMs;
const CHALLENGE_WAIT_POLL_MS = DEFAULT_GATE_TIMINGS.humanGatePollMs;
const RELOAD_EVERY_N_POLLS = 3;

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

    if (pollCount % RELOAD_EVERY_N_POLLS === 1) {
      await win.webContents.loadURL(targetUrl).catch(() => undefined);
    }
    const probe = await runProbe(win, spec, false);
    if (probe?.contentReady && probe.gate === null) return;
    if (probe && !probe.gate && probe.hasBodyContent) return;
    if (probe?.gate?.kind === 'soft_modal') {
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
    if (options?.onChallenge) {
      await options.onChallenge();
      return targetUrl;
    }
    await waitForChallengeHumanPass({ win, targetUrl, siteSpecs, options, logger });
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

export function createElectronSpaDriver(params: {
  readonly win: BrowserWindow;
  readonly siteSpecs: readonly SiteSpec[];
  readonly networkTracker: NetworkActivityTracker;
  readonly options?: GateWaitOptions;
  readonly logger: LoggerPort;
}): SpaCaptureDriver {
  const { win, siteSpecs, networkTracker, options, logger } = params;
  const domActivityScript = buildDomActivityScript();
  const lightNudgeScript = buildLightNudgeScript();

  return {
    runProbe: (spec, allowTransientWait) => runProbe(win, spec, allowTransientWait),
    async runDomSensor(): Promise<DomActivitySnapshot | null> {
      if (win.isDestroyed()) return null;
      try {
        const res = (await win.webContents.executeJavaScript(domActivityScript)) as unknown;
        return res && typeof res === 'object' ? (res as DomActivitySnapshot) : null;
      } catch {
        return null;
      }
    },
    async runLightNudge(): Promise<void> {
      if (win.isDestroyed()) return;
      await win.webContents.executeJavaScript(lightNudgeScript).catch(() => false);
    },
    async dismissSoftModals(spec: SiteSpec): Promise<number> {
      if (win.isDestroyed()) return 0;
      const res = (await win.webContents
        .executeJavaScript(buildDismissModalScript(spec))
        .catch(() => 0)) as unknown;
      return typeof res === 'number' ? res : 0;
    },
    async runScrollStep(config: TrafficScrollStepConfig): Promise<TrafficScrollStepResult | null> {
      if (win.isDestroyed()) return null;
      try {
        const res = (await win.webContents.executeJavaScript(
          buildTrafficScrollStepScript(config),
        )) as unknown;
        return res && typeof res === 'object' ? (res as TrafficScrollStepResult) : null;
      } catch {
        return null;
      }
    },
    async runScrollReset(cleanupSensor: boolean): Promise<void> {
      if (win.isDestroyed()) return;
      await win.webContents
        .executeJavaScript(buildTrafficScrollResetScript(cleanupSensor))
        .catch(() => false);
    },
    getCurrentUrl: () => (win.isDestroyed() ? '' : win.webContents.getURL() || ''),
    isDestroyed: () => win.isDestroyed(),
    getNetworkSnapshot: () => networkTracker.getSnapshot(),
    nowMs: () => Date.now(),
    sleep,
    async onHumanGate({ spec, gateKind, intendedTargetUrl }) {
      if (options?.reportGates) {
        throw new VerificationRequired(
          gateKind === 'challenge' ? 'challenge' : 'login_required',
          win.webContents.getTitle(),
        );
      }
      const targetUrl = await waitForHumanGatePass({
        win,
        initialSpec: spec,
        siteSpecs,
        gateKind,
        intendedTargetUrl,
        options,
        logger,
      });
      return {
        targetUrl,
        retryRequested: options?.isChallengeRetryRequested?.() ?? false,
      };
    },
  };
}

export async function settleAndBypassGates(
  win: BrowserWindow,
  pageUrl: string,
  options: GateWaitOptions | undefined,
  logger: LoggerPort,
  siteSpecs: readonly SiteSpec[] = getDefaultSiteSpecs(),
): Promise<SiteSpec> {
  const networkTracker = createNetworkActivityTracker();
  const unsub = !win.isDestroyed()
    ? registerClipNetworkLifecycleObserver(
        win.webContents.session,
        win.webContents.id,
        networkTracker,
      )
    : () => undefined;
  try {
    const driver = createElectronSpaDriver({ win, siteSpecs, networkTracker, options, logger });
    const res = await settleViewportZero({
      driver,
      pageUrl,
      siteSpecs,
      signal: options?.signal,
    });
    return res.spec;
  } finally {
    unsub();
  }
}
