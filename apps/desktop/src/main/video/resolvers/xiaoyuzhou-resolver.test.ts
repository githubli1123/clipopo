import type { LoggerPort } from '@clipopo/core';
import { describe, expect, it, vi } from 'vitest';
import { formatYtDlpError, parseYtDlpProgressLine } from '../ytdlp-progress.js';
import { xiaoyuzhouResolver } from './xiaoyuzhou-resolver.js';

function createNoopLogger(): LoggerPort {
  const noop = (): void => {};
  return {
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
    child: () => createNoopLogger(),
  };
}

describe('xiaoyuzhouResolver & ytdlp-progress', () => {
  it('parses __NEXT_DATA__ directly from Xiaoyuzhou episode HTML', async () => {
    const html = `<html><head><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: {
        pageProps: {
          episode: {
            title: 'AI 工程实践',
            duration: 1845,
            podcast: { title: '技术电台' },
            image: { picUrl: 'https://img.example.com/cover.jpg' },
            media: { key: 'ep123.m4a' },
          },
        },
      },
    })}</script></head></html>`;
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(html, { status: 200 })),
    );
    const url = 'https://www.xiaoyuzhoufm.com/episode/65abc123def456';
    const res = await xiaoyuzhouResolver.resolveMetadata({
      url,
      route: { kind: 'video', platform: 'xiaoyuzhou', videoId: '65abc123def456' },
      ytDlp: { dumpMetadata: vi.fn() },
      ytDlpOpts: {},
      getCookieHeader: () => Promise.resolve(''),
      logger: createNoopLogger(),
      fetchImpl,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toMatchObject({
      platform: 'xiaoyuzhou',
      videoId: '65abc123def456',
      title: 'AI 工程实践',
      uploader: '技术电台',
      durationSec: 1845,
      isAudioOnly: true,
      directAudioUrl: 'https://media.xiaoyuzhoufm.com/ep123.m4a',
    });
  });

  it('falls back to _next/data JSON when __NEXT_DATA__ is absent', async () => {
    const fetchImpl = vi.fn<typeof fetch>((input) => {
      const target =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (target.includes('/_next/data/')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              pageProps: {
                episode: {
                  title: 'Fallback Episode',
                  enclosure: { url: 'https://cdn.example.com/ep.mp3' },
                },
              },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('<html>{"buildId":"bid-1"}</html>', { status: 200 }));
    });
    const url = 'https://www.xiaoyuzhoufm.com/episode/abcdef1234';
    const res = await xiaoyuzhouResolver.resolveMetadata({
      url,
      route: { kind: 'video', platform: 'xiaoyuzhou', videoId: 'abcdef1234' },
      ytDlp: { dumpMetadata: vi.fn() },
      ytDlpOpts: {},
      getCookieHeader: () => Promise.resolve(''),
      logger: createNoopLogger(),
      fetchImpl,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.directAudioUrl).toBe('https://cdn.example.com/ep.mp3');
  });

  it('parses yt-dlp download progress lines and formats actionable Chinese errors', () => {
    expect(parseYtDlpProgressLine('[download]  42.3% of ~120.5MiB at  8.50MiB/s ETA 00:08')).toBe(
      '正在下载 42.3%（~120.5MiB · 8.50MiB/s）',
    );
    expect(parseYtDlpProgressLine('[Merger] Merging formats into "out.mp4"')).toBe(
      '正在合并音视频流...',
    );
    expect(parseYtDlpProgressLine('[info] unrelated line')).toBeNull();

    expect(formatYtDlpError('HTTP Error 412: Precondition Failed', '视频下载')).toContain(
      '浏览器与站点登录',
    );
    const botMsg = formatYtDlpError('Sign in to confirm you’re not a bot', '视频下载');
    expect(botMsg).toContain('当前网络环境');
    expect(botMsg).toContain('浏览器与站点登录');
    expect(botMsg).not.toMatch(/VPN|节点|翻墙/i);
    expect(formatYtDlpError('Sign in to confirm you\ufffdre not a bot', '视频下载')).toContain(
      '当前网络环境',
    );
    expect(formatYtDlpError('Private video. Sign in if you have access', '视频下载')).toContain(
      '视频下载失败',
    );
    const loginMsg = formatYtDlpError('ERROR: login required to view this video', '视频下载');
    expect(loginMsg).toContain('登录凭证');
    expect(loginMsg).toContain('浏览器与站点登录');
    const geoMsg = formatYtDlpError('Video not available in your country', '视频下载');
    expect(geoMsg).toContain('地区版权限制');
    expect(geoMsg).not.toContain('配置代理');
    expect(formatYtDlpError('ProxyError: unable to connect', '视频下载')).toContain('网络代理');
  });
});
