import type { LoggerPort } from '@clipopo/core';
import { describe, expect, it, vi } from 'vitest';
import { fetchBilibiliSubtitles } from './bilibili-subtitles.js';

function createNoopLogger(): LoggerPort {
  const logger: LoggerPort = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    fatal: () => undefined,
    child: () => logger,
  };
  return logger;
}

describe('bilibili-subtitles', () => {
  it('resolves b23.tv, picks human Chinese track over AI track, and passes cookies', async () => {
    const seenCookies: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const cookie = (init?.headers as Record<string, string> | undefined)?.['Cookie'];
      if (cookie) seenCookies.push(cookie);

      if (url.includes('b23.tv')) {
        return Promise.resolve({
          ok: true,
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
        } as Response);
      }
      if (url.includes('/x/web-interface/view')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              code: 0,
              data: { pages: [{ cid: 111 }, { cid: 222 }] },
            }),
          ),
        );
      }
      if (url.includes('/x/player/wbi/v2')) {
        expect(url).toContain('cid=222');
        return Promise.resolve(
          new Response(
            JSON.stringify({
              code: 0,
              data: {
                subtitle: {
                  subtitles: [
                    { lan: 'ai-zh', ai_type: 1, subtitle_url: '//aisub.hdslb.com/ai.json' },
                    { lan: 'zh-CN', ai_type: 0, subtitle_url: '//aisub.hdslb.com/human.json' },
                  ],
                },
              },
            }),
          ),
        );
      }
      if (url === 'https://aisub.hdslb.com/human.json') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              body: [
                { from: 1.2, to: 3.4, content: '大家好' },
                { from: 4, to: 7, content: '开始讲解' },
              ],
            }),
          ),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    const res = await fetchBilibiliSubtitles('https://b23.tv/short123', {
      logger: createNoopLogger(),
      getCookieHeader: () => Promise.resolve('SESSDATA=secret'),
      fetchImpl,
    });

    expect(res).toEqual({
      bvid: 'BV1xx411c7mD',
      cid: 222,
      page: 2,
      language: 'zh-CN',
      segments: [
        { startSec: 1.2, endSec: 3.4, text: '大家好' },
        { startSec: 4, endSec: 7, text: '开始讲解' },
      ],
    });
    expect(seenCookies.every((c) => c === 'SESSDATA=secret')).toBe(true);
    // Only view + player API on bilibili.com receive cookies; CDN hdslb.com does not
    expect(seenCookies).toHaveLength(2);
  });

  it('blocks untrusted or private subtitle_url hosts and never forwards cookies to them', async () => {
    const runCase = async (subtitleUrl: string) => {
      const seenUrls: string[] = [];
      const fetchImpl = vi.fn<typeof fetch>((input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        seenUrls.push(url);
        if (url.includes('/x/web-interface/view')) {
          return Promise.resolve(new Response(JSON.stringify({ code: 0, data: { cid: 99 } })));
        }
        if (url.includes('/x/player/wbi/v2')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                code: 0,
                data: {
                  subtitle: {
                    subtitles: [{ lan: 'zh-CN', ai_type: 0, subtitle_url: subtitleUrl }],
                  },
                },
              }),
            ),
          );
        }
        return Promise.resolve(new Response('{}', { status: 200 }));
      });

      const res = await fetchBilibiliSubtitles('https://www.bilibili.com/video/BV1evil', {
        logger: createNoopLogger(),
        getCookieHeader: () => Promise.resolve('SESSDATA=secret'),
        fetchImpl,
      });
      expect(res).toBeNull();
      expect(seenUrls).not.toContain(subtitleUrl);
    };

    await runCase('https://evil.example.com/sub.json');
    await runCase('http://127.0.0.1:8080/sub.json');
    await runCase('http://169.254.169.254/latest/meta-data/');
  });

  it('returns null gracefully when no subtitle tracks exist', async () => {
    const fetchImpl = vi.fn<typeof fetch>((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/x/web-interface/view')) {
        return Promise.resolve(new Response(JSON.stringify({ code: 0, data: { cid: 99 } })));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } })),
      );
    });

    const res = await fetchBilibiliSubtitles('https://www.bilibili.com/video/BV1abc', {
      logger: createNoopLogger(),
      fetchImpl,
    });
    expect(res).toBeNull();
  });
});
