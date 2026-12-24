import type { LoggerPort } from '@clipopo/core';
import { throwAppError } from '@clipopo/shared';
import type { BrowserWindow } from 'electron';
import { waitForChallengeHumanPass, type GateWaitOptions } from './capture-gates.js';
import { clearClipSessionRiskCookies } from './clip-cookies.js';

const MAX_CHALLENGE_HUMAN_WAITS = 3;

export type ChallengeRecoveryAction = 'cookie_cleaned' | 'waited_human';

export type ChallengeTraceEmitter = (
  stage: string,
  step: string,
  startedAtMs: number,
  status: 'ok' | 'warn' | 'error',
  detail?: string,
) => void;

/**
 * 快照层检出人机校验拦截页后的恢复动作（供采集循环调用）：
 * 1. 首次命中：静默清理该域 CF 风控 Cookie（不动登录态），调用方重采；
 * 2. 仍命中：自动在内置浏览器中以新标签打开目标页，等待用户人工完成验证
 *    （最多 3 次，180s/次）；
 * 3. 全部失败：明确报错中止，绝不把拦截页当正文返回。
 */
export async function recoverFromCapturedChallenge(params: {
  readonly win: BrowserWindow;
  readonly host: string;
  readonly targetUrl: string;
  readonly signature: string;
  readonly riskCookieCleaned: boolean;
  readonly humanWaitsUsed: number;
  readonly options?: GateWaitOptions;
  readonly logger: LoggerPort;
  readonly emitStep: ChallengeTraceEmitter;
}): Promise<ChallengeRecoveryAction> {
  const { win, host, targetUrl, signature, logger, emitStep } = params;

  if (!params.riskCookieCleaned) {
    emitStep('loading', 'challenge_cookie_retry', Date.now(), 'warn', `signature=${signature}`);
    logger.warn('challenge interstitial captured; clearing risk cookies and retrying', {
      host,
      signature,
    });
    await clearClipSessionRiskCookies(host);
    if (win.isDestroyed()) {
      throwAppError('FORBIDDEN', '采集窗口已关闭，剪藏已中止', { retryable: true });
    }
    return 'cookie_cleaned';
  }

  if (params.humanWaitsUsed >= MAX_CHALLENGE_HUMAN_WAITS) {
    throwAppError('FORBIDDEN', '页面处于人机校验状态，已中止剪藏', { retryable: true });
  }
  emitStep(
    'loading',
    'challenge_wait_user',
    Date.now(),
    'warn',
    `signature=${signature}, attempt=${params.humanWaitsUsed + 1}`,
  );
  logger.warn('challenge persists; opening built-in browser for human verification', {
    host,
    signature,
    attempt: params.humanWaitsUsed + 1,
  });
  await waitForChallengeHumanPass({
    win,
    targetUrl,
    options: params.options,
    logger,
  });
  if (win.isDestroyed()) {
    throwAppError('FORBIDDEN', '采集窗口已关闭，剪藏已中止', { retryable: true });
  }
  return 'waited_human';
}
