import { normalizeServerScope } from './local-store-kv.js';
import type { DesktopAuthSession } from './types.js';

export function workspaceKey(key: string, session: DesktopAuthSession | null): string {
  return key + ':' + (session ? JSON.stringify([session.serverUrl, session.user.id]) : 'guest');
}

export function documentScope(
  session: Pick<DesktopAuthSession, 'serverUrl' | 'user'> | null,
): string {
  return session ? accountScope(session.serverUrl, session.user.id) : 'guest';
}

export function accountScope(serverUrl: string, userId: string): string {
  return JSON.stringify([normalizeServerScope(serverUrl), userId]);
}
