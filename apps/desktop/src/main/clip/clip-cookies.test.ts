import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getCookies } = vi.hoisted(() => ({
  getCookies: vi.fn<() => Promise<Electron.Cookie[]>>(),
}));

vi.mock('electron', () => ({
  app: {},
  BrowserWindow: vi.fn(),
  session: {
    fromPartition: () => ({
      cookies: {
        get: getCookies,
      },
    }),
  },
}));

import { exportClipSessionNetscapeCookies, resolveCookieExportDomains } from './clip-cookies.js';

function makeCookie(
  partial: Partial<Electron.Cookie> & Pick<Electron.Cookie, 'name' | 'value' | 'domain'>,
): Electron.Cookie {
  return {
    path: '/',
    secure: true,
    sameSite: 'lax',
    ...partial,
  };
}

describe('clip-cookies Netscape export', () => {
  beforeEach(() => {
    getCookies.mockReset();
  });

  it('resolves registrable domain families for short links and YouTube/Google', () => {
    expect([...resolveCookieExportDomains('www.youtube.com')]).toEqual([
      'youtube.com',
      'google.com',
    ]);
    expect([...resolveCookieExportDomains('youtu.be')]).toEqual(['youtube.com', 'google.com']);
    expect([...resolveCookieExportDomains('b23.tv')]).toEqual(['b23.tv', 'bilibili.com']);
    expect([...resolveCookieExportDomains('www.bilibili.com')]).toEqual(['bilibili.com']);
  });

  it('exports YouTube and Google cookies across paths for watch and youtu.be URLs while isolating other sites', async () => {
    const futureSec = Math.floor(Date.now() / 1000) + 3600;
    const pastSec = Math.floor(Date.now() / 1000) - 60;
    getCookies.mockResolvedValue([
      makeCookie({
        name: 'SAPISID',
        value: 'sapisid-val',
        domain: '.youtube.com',
        expirationDate: futureSec,
      }),
      makeCookie({
        name: 'YT_API_COOKIE',
        value: 'api-val',
        domain: 'www.youtube.com',
        path: '/youtubei',
      }),
      makeCookie({
        name: 'SID',
        value: 'google-sid',
        domain: '.google.com',
        expirationDate: futureSec,
      }),
      makeCookie({
        name: 'EXPIRED_COOKIE',
        value: 'old',
        domain: '.youtube.com',
        expirationDate: pastSec,
      }),
      makeCookie({
        name: 'SESSDATA',
        value: 'bili-secret',
        domain: '.bilibili.com',
        expirationDate: futureSec,
      }),
    ]);

    for (const url of [
      'https://www.youtube.com/watch?v=HOWjHEr3j_w',
      'https://youtu.be/HOWjHEr3j_w',
    ]) {
      const exported = await exportClipSessionNetscapeCookies(url);
      expect(exported).not.toBeNull();
      expect(exported).toContain(
        `.youtube.com\tTRUE\t/\tTRUE\t${String(futureSec)}\tSAPISID\tsapisid-val`,
      );
      expect(exported).toContain(
        'www.youtube.com\tFALSE\t/youtubei\tTRUE\t0\tYT_API_COOKIE\tapi-val',
      );
      expect(exported).toContain(
        `.google.com\tTRUE\t/\tTRUE\t${String(futureSec)}\tSID\tgoogle-sid`,
      );
      expect(exported).not.toContain('EXPIRED_COOKIE');
      expect(exported).not.toContain('SESSDATA');
    }
  });

  it('exports bilibili.com cookies for b23.tv short URLs and blocks unsafe local URLs', async () => {
    const futureSec = Math.floor(Date.now() / 1000) + 3600;
    getCookies.mockResolvedValue([
      makeCookie({
        name: 'SESSDATA',
        value: 'bili-secret',
        domain: '.bilibili.com',
        expirationDate: futureSec,
      }),
      makeCookie({
        name: 'SAPISID',
        value: 'yt-secret',
        domain: '.youtube.com',
        expirationDate: futureSec,
      }),
    ]);

    const biliExport = await exportClipSessionNetscapeCookies('https://b23.tv/abc123');
    expect(biliExport).toContain('SESSDATA\tbili-secret');
    expect(biliExport).not.toContain('SAPISID');

    expect(await exportClipSessionNetscapeCookies('http://127.0.0.1:8080/video')).toBeNull();
  });
});
