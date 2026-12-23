import { EventEmitter } from 'node:events';
import type { LoggerPort } from '@clipopo/core';
import type { HandlerDetails, WebContents, WindowOpenHandlerResponse } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { installCaptureNavigationGuard } from './navigation-guard.js';

function createNoopLogger(): LoggerPort {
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

function createFakeWebContents(): {
  readonly webContents: WebContents;
  readonly emitter: EventEmitter;
  readonly setAudioMuted: ReturnType<typeof vi.fn>;
  readonly invokeWindowOpen: (url: string) => WindowOpenHandlerResponse;
} {
  const emitter = new EventEmitter();
  const setAudioMuted = vi.fn();
  let windowOpenHandler: ((details: HandlerDetails) => WindowOpenHandlerResponse) | null = null;
  const fake = {
    on: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.on(event, listener);
      return fake;
    },
    setAudioMuted,
    setWindowOpenHandler: (handler: (details: HandlerDetails) => WindowOpenHandlerResponse) => {
      windowOpenHandler = handler;
    },
  };
  return {
    webContents: fake as unknown as WebContents,
    emitter,
    setAudioMuted,
    invokeWindowOpen: (url: string) => {
      if (!windowOpenHandler) throw new Error('window open handler not registered');
      return windowOpenHandler({ url } as HandlerDetails);
    },
  };
}

function emitNav(emitter: EventEmitter, eventName: string, url: string, isMainFrame: boolean) {
  const preventDefault = vi.fn();
  emitter.emit(eventName, { url, isMainFrame, isSameDocument: false, preventDefault });
  return preventDefault;
}

describe('installCaptureNavigationGuard', () => {
  it('blocks custom schemes across all navigation events and window.open in capture mode', () => {
    const logger = createNoopLogger();
    const { webContents, emitter, setAudioMuted, invokeWindowOpen } = createFakeWebContents();
    installCaptureNavigationGuard(webContents, logger);

    expect(setAudioMuted).toHaveBeenCalledWith(true);
    expect(emitNav(emitter, 'will-navigate', 'bitbrowser://probe', true)).toHaveBeenCalledTimes(1);
    expect(emitNav(emitter, 'will-frame-navigate', 'douyin://open', false)).toHaveBeenCalledTimes(
      1,
    );
    expect(emitNav(emitter, 'will-redirect', 'adspower://detect', false)).toHaveBeenCalledTimes(1);
    expect(invokeWindowOpen('bitbrowser://probe')).toEqual({ action: 'deny' });
    expect(invokeWindowOpen('https://www.douyin.com/')).toEqual({ action: 'deny' });

    const unloadPrevent = vi.fn();
    emitter.emit('will-prevent-unload', { preventDefault: unloadPrevent });
    expect(unloadPrevent).toHaveBeenCalledTimes(1);

    const basicAuthPrevent = vi.fn();
    const basicAuthCb = vi.fn();
    emitter.emit(
      'login',
      { preventDefault: basicAuthPrevent },
      {},
      { isProxy: false },
      basicAuthCb,
    );
    expect(basicAuthPrevent).toHaveBeenCalledTimes(1);
    expect(basicAuthCb).toHaveBeenCalledTimes(1);

    const proxyAuthPrevent = vi.fn();
    const proxyAuthCb = vi.fn();
    emitter.emit('login', { preventDefault: proxyAuthPrevent }, {}, { isProxy: true }, proxyAuthCb);
    expect(proxyAuthPrevent).not.toHaveBeenCalled();
    expect(proxyAuthCb).not.toHaveBeenCalled();

    expect(emitNav(emitter, 'will-frame-navigate', 'about:blank', false)).not.toHaveBeenCalled();
    expect(
      emitNav(emitter, 'will-frame-navigate', 'blob:https://www.douyin.com/id', false),
    ).not.toHaveBeenCalled();
    expect(
      emitNav(emitter, 'will-navigate', 'https://www.douyin.com/video/1', true),
    ).not.toHaveBeenCalled();
  });

  it('allows safe https popups while denying custom schemes in allowSafePopups mode', () => {
    const logger = createNoopLogger();
    const { webContents, emitter, setAudioMuted, invokeWindowOpen } = createFakeWebContents();
    installCaptureNavigationGuard(webContents, logger, {
      allowSafePopups: true,
      partition: 'persist:webclip',
    });

    expect(setAudioMuted).not.toHaveBeenCalled();
    const unloadPrevent = vi.fn();
    emitter.emit('will-prevent-unload', { preventDefault: unloadPrevent });
    expect(unloadPrevent).toHaveBeenCalledTimes(1);

    const denied = invokeWindowOpen('bitbrowser://probe');
    expect(denied).toEqual({ action: 'deny' });

    const allowed = invokeWindowOpen('https://accounts.example.com/oauth');
    expect(allowed.action).toBe('allow');
    if (allowed.action === 'allow') {
      expect(allowed.overrideBrowserWindowOptions?.webPreferences?.sandbox).toBe(true);
      expect(allowed.overrideBrowserWindowOptions?.webPreferences?.partition).toBe(
        'persist:webclip',
      );
    }
  });
});
