export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = navigator.platform || '';
  if (/mac/i.test(platform)) return true;
  return /macintosh|mac os x/i.test(navigator.userAgent || '');
}

export function formatShortcut(mac: string, other: string): string {
  return isMacPlatform() ? mac : other;
}
