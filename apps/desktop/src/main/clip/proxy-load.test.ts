import type { LoggerPort } from '@clipopo/core';
import type { BrowserWindow, Session } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isAbortedNavigationError, loadWithProxyFallback } from './proxy-load.js';

const { waitForInitialDocumentMock } = vi.hoisted(() => ({
  waitForInitialDocumentMock: vi.fn(),
}));

vi.mock('./capture-gates.js', () => ({
  assertNotAborted: vi.fn(),
  waitForInitialDocument: waitForInitialDocumentMock,
}));

function makeLogger(): LoggerPort {
  const logger: LoggerPort = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: () => logger,
  };
  return logger;
}

describe('proxy-load helpers', () => {
  beforeEach(() => {
    waitForInitialDocumentMock.mockReset();
  });

  it('identifies ERR_ABORTED (-3) navigation errors across code, errno, and message', () => {
    expect(isAbortedNavigationError({ code: 'ERR_ABORTED' })).toBe(true);
    expect(isAbortedNavigationError({ errno: -3 })).toBe(true);
    expect(
      isAbortedNavigationError(
        new Error("ERR_ABORTED (-3) loading 'https://www.zhihu.com/account/unhuman'"),
      ),
    ).toBe(true);
    expect(isAbortedNavigationError(new Error('ERR_PROXY_CONNECTION_FAILED (-130)'))).toBe(false);
    expect(isAbortedNavigationError(null)).toBe(false);
  });

  it('stays on system proxy when loadURL throws ERR_ABORTED and redirect document settles', async () => {
    const loadURL = vi
      .fn()
      .mockRejectedValueOnce(new Error("ERR_ABORTED (-3) loading 'https://www.zhihu.com/signin'"));
    const setProxy = vi.fn().mockResolvedValue(undefined);
    waitForInitialDocumentMock.mockResolvedValueOnce(true);

    const win = {
      loadURL,
      isDestroyed: () => false,
    } as unknown as BrowserWindow;
    const ses = { setProxy } as unknown as Session;

    const mode = await loadWithProxyFallback(
      win,
      ses,
      'https://www.zhihu.com/question/1',
      makeLogger(),
    );

    expect(mode).toBe('system');
    expect(setProxy).toHaveBeenCalledTimes(1);
    expect(setProxy).toHaveBeenCalledWith({ mode: 'system' });
    expect(loadURL).toHaveBeenCalledTimes(1);
  });

  it('falls back to direct proxy when system proxy fails with a network error', async () => {
    const loadURL = vi
      .fn()
      .mockRejectedValueOnce(new Error('ERR_PROXY_CONNECTION_FAILED (-130)'))
      .mockResolvedValueOnce(undefined);
    const setProxy = vi.fn().mockResolvedValue(undefined);
    waitForInitialDocumentMock.mockResolvedValueOnce(true);

    const win = {
      loadURL,
      isDestroyed: () => false,
    } as unknown as BrowserWindow;
    const ses = { setProxy } as unknown as Session;

    const mode = await loadWithProxyFallback(win, ses, 'https://example.com', makeLogger());

    expect(mode).toBe('direct');
    expect(setProxy).toHaveBeenNthCalledWith(1, { mode: 'system' });
    expect(setProxy).toHaveBeenNthCalledWith(2, { mode: 'direct' });
    expect(loadURL).toHaveBeenCalledTimes(2);
  });
});
