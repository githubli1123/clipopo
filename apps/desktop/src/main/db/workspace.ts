import type { DesktopAuthSession } from './types.js';

export function workspaceKey(key: string, session: DesktopAuthSession | null): string {
  return key + ':' + (session ? JSON.stringify([session.serverUrl, session.user.id]) : 'guest');
}
