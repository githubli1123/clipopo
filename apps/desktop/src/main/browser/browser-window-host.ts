import type { LoggerPort } from '@clipopo/core';
import { BrowserTabService } from './browser-tab-service.js';
import { loadDesktopEnv } from '../env.js';

let instance: BrowserTabService | null = null;

/**
 * 内置浏览器多标签服务单例（ekko BrowserManager 单实例模式）。
 * index.ts 与 IPC handler 共享同一实例，应用退出时统一 dispose。
 */
export function getBrowserTabService(logger: LoggerPort): BrowserTabService {
  if (!instance) {
    instance = new BrowserTabService(logger);
    const env = loadDesktopEnv();
    instance.setChromeDevUrl(env.rendererDevUrl);
  }
  return instance;
}

export function disposeBrowserTabService(): void {
  instance?.dispose();
  instance = null;
}
