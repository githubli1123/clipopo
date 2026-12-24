import { isSafeExternalUrl } from '../clip/capturer-security.js';
import { throwAppError } from '@clipopo/shared';

/**
 * 内置浏览器标签页导航白名单：与剪藏采集同一套 SSRF 边界（仅公网 http/https），
 * 拒绝内网/元数据地址，防止内置浏览器被用作 SSRF 跳板。
 */
export function normalizeBrowserTabUrl(rawInput: string): string {
  const raw = rawInput.trim();
  if (!raw) {
    throwAppError('INVALID_INPUT', '请输入网址', { retryable: false });
  }
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  if (!isSafeExternalUrl(candidate)) {
    throwAppError('INVALID_INPUT', '仅支持访问公网 http/https 网址', { retryable: false });
  }
  return candidate;
}

export function isAllowedBrowserTabUrl(rawUrl: string): boolean {
  return isSafeExternalUrl(rawUrl);
}
