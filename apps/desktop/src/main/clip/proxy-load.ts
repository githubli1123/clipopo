import type { LoggerPort } from '@clipopo/core';
import type { BrowserWindow, Session } from 'electron';
import { assertNotAborted, waitForInitialDocument } from './capture-gates.js';

export type ClipProxyMode = 'system' | 'direct';

export function isAbortedNavigationError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const record = error as { code?: unknown; errno?: unknown; message?: unknown };
  if (record.code === 'ERR_ABORTED' || record.errno === -3) {
    return true;
  }
  return typeof record.message === 'string' && record.message.includes('ERR_ABORTED');
}

/**
 * 采集窗口加载：优先走系统代理（clash 等），失败再尝试直连。
 * 被墙站点（如 v2ex.com）直连必然超时，只有系统代理线路可达。
 * 若收到 ERR_ABORTED (-3)，通常意味着站点已返回并触发前端 JS 重定向，
 * 不视为代理不可达，直接等待当前跳转目标就绪，避免误把共享会话降级成直连。
 */
export async function loadWithProxyFallback(
  win: BrowserWindow,
  ses: Session,
  pageUrl: string,
  logger: LoggerPort,
  signal?: AbortSignal,
): Promise<ClipProxyMode> {
  for (const mode of ['system', 'direct'] as const) {
    assertNotAborted(signal);
    await ses.setProxy({ mode }).catch(() => undefined);
    let loadFailed = false;
    try {
      await win.loadURL(pageUrl);
    } catch (error: unknown) {
      if (isAbortedNavigationError(error)) {
        logger.debug('clip window loadURL interrupted by in-page redirect', { mode, error });
      } else {
        loadFailed = true;
        logger.warn('clip window loadURL warning', { mode, error });
      }
    }
    if (win.isDestroyed() || signal?.aborted) return mode;
    if (loadFailed) continue;
    if (await waitForInitialDocument(win, 12_000)) return mode;
  }
  return 'direct';
}
