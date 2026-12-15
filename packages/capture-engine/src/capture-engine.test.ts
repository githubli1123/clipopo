import { CAPTURE_DOM_ATTRS } from '@clipopo/shared';
import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import {
  CAPTURE_ENGINE_VERSION,
  DESKTOP_CAPTURE_OPTIONS,
  MOBILE_CAPTURE_OPTIONS,
  buildLazyScrollScript,
  buildSnapshotScript,
  resolveCaptureOptions,
  runLazyScroll,
  runSnapshotCollector,
  type SnapshotCollectorConfig,
} from './index.js';

function createConfig(overrides?: Partial<SnapshotCollectorConfig>): SnapshotCollectorConfig {
  return {
    attrs: CAPTURE_DOM_ATTRS,
    markHiddenElements: DESKTOP_CAPTURE_OPTIONS.markHiddenElements,
    flattenShadowDom: DESKTOP_CAPTURE_OPTIONS.flattenShadowDom,
    preserveVideos: DESKTOP_CAPTURE_OPTIONS.preserveVideos,
    whitelistedEmbedHosts: DESKTOP_CAPTURE_OPTIONS.whitelistedEmbedHosts,
    maxMediaHints: DESKTOP_CAPTURE_OPTIONS.maxMediaHints,
    ...overrides,
  };
}

describe('@clipopo/capture-engine', () => {
  it('resolves desktop and mobile capture profiles with expected tradeoffs', () => {
    expect(CAPTURE_ENGINE_VERSION).toBe('0.1.0');
    const desktop = resolveCaptureOptions();
    const mobile = resolveCaptureOptions({ profile: 'mobile' });
    expect(desktop.flattenShadowDom).toBe(true);
    expect(mobile.flattenShadowDom).toBe(false);
    expect(mobile.maxScrollSteps).toBeLessThan(MOBILE_CAPTURE_OPTIONS.maxScrollSteps + 1);
    expect(mobile.maxScrollSteps).toBeLessThan(desktop.maxScrollSteps);
  });

  it('marks hidden elements, freezes image/video metadata, preserves embeds, and cleans live DOM', () => {
    const html = `<!doctype html>
      <html lang="zh-CN">
        <head>
          <title>Rich Media Article</title>
          <link rel="canonical" href="https://blog.example.com/posts/1" />
          <link rel="stylesheet" href="/app.css" />
          <script>window.__secret = 1;</script>
          <script type="application/ld+json">{"@type":"Article"}</script>
        </head>
        <body>
          <!-- secret comment -->
          <div id="secret-banner" class="hidden-by-css">Ad Banner</div>
          <article>
            <img id="hero" src="/hero-small.jpg" alt="Hero" />
            <video id="clip" poster="/poster.jpg" title="Walkthrough">
              <source src="/demo.mp4" type="video/mp4" />
            </video>
            <iframe id="bili" src="https://player.bilibili.com/player.html?bvid=BV1xx" title="B站演示"></iframe>
            <iframe id="ad-frame" src="https://ads.tracker.example/frame.html"></iframe>
          </article>
        </body>
      </html>`;
    const { document } = parseHTML(html);
    Object.defineProperty(document, 'URL', {
      value: 'https://blog.example.com/posts/1',
      configurable: true,
    });

    const hero = document.getElementById('hero') as unknown as Record<string, unknown>;
    hero.currentSrc = 'https://cdn.example.com/hero-hd.jpg';
    hero.naturalWidth = 1600;
    hero.naturalHeight = 900;

    const clip = document.getElementById('clip') as unknown as Record<string, unknown>;
    clip.videoWidth = 1280;
    clip.videoHeight = 720;

    const snap = runSnapshotCollector(
      document,
      {
        getComputedStyle(el: Element) {
          if (el.id === 'secret-banner') {
            return { display: 'none', visibility: 'visible', opacity: '1' };
          }
          return { display: 'block', visibility: 'visible', opacity: '1' };
        },
      },
      createConfig(),
    );

    expect(snap.pageTitle).toBe('Rich Media Article');
    expect(snap.metaHints).toEqual({
      title: 'Rich Media Article',
      canonicalUrl: 'https://blog.example.com/posts/1',
      language: 'zh-CN',
    });

    expect(snap.html).not.toContain('Ad Banner');
    expect(snap.html).not.toContain('secret comment');
    expect(snap.html).not.toContain('__secret');
    expect(snap.html).not.toContain('ads.tracker.example');
    expect(snap.html).toContain('application/ld+json');
    expect(snap.html).toContain('https://cdn.example.com/hero-hd.jpg');
    expect(snap.html).toContain('<video');
    expect(snap.html).toContain('player.bilibili.com');

    expect(snap.mediaHints).toEqual([
      {
        kind: 'image',
        url: 'https://cdn.example.com/hero-hd.jpg',
        alt: 'Hero',
        width: 1600,
        height: 900,
      },
      {
        kind: 'video',
        url: 'https://blog.example.com/demo.mp4',
        posterUrl: 'https://blog.example.com/poster.jpg',
        title: 'Walkthrough',
        width: 1280,
        height: 720,
        mimeType: 'video/mp4',
      },
      {
        kind: 'embed',
        url: 'https://player.bilibili.com/player.html?bvid=BV1xx',
        title: 'B站演示',
        provider: 'bilibili',
      },
    ]);

    // Live DOM must not keep temporary data-clipopo-* attributes
    expect(document.getElementById('secret-banner')?.hasAttribute(CAPTURE_DOM_ATTRS.hidden)).toBe(
      false,
    );
    expect(document.getElementById('hero')?.hasAttribute(CAPTURE_DOM_ATTRS.src)).toBe(false);
  });

  it('flattens open shadow DOM when enabled and skips when disabled (mobile profile)', () => {
    const { document } = parseHTML('<html><body><x-card></x-card></body></html>');
    const host = document.querySelector('x-card');
    expect(host).not.toBeNull();
    if (!host) {
      return;
    }
    const shadowPara = document.createElement('p');
    shadowPara.textContent = 'Inside open shadow DOM';
    Object.defineProperty(host, 'shadowRoot', {
      value: { mode: 'open', childNodes: [shadowPara] },
      configurable: true,
    });

    const withShadow = runSnapshotCollector(document, {}, createConfig({ flattenShadowDom: true }));
    expect(withShadow.html).toContain('Inside open shadow DOM');
    expect(withShadow.html).toContain('data-clipopo-shadow-host="x-card"');

    const withoutShadow = runSnapshotCollector(
      document,
      {},
      createConfig({ flattenShadowDom: false }),
    );
    expect(withoutShadow.html).not.toContain('Inside open shadow DOM');
  });

  it('runs bounded lazy scroll and generates self-contained injectable scripts', async () => {
    const { document } = parseHTML(
      '<html><body><img loading="lazy" src="/a.png" /><div style="height:2000px"></div></body></html>',
    );
    Object.defineProperty(document.body, 'scrollHeight', { value: 2000, configurable: true });
    const scrollTo = vi.fn();

    await runLazyScroll(
      document,
      { scrollTo },
      {
        lazyScroll: true,
        scrollStepPx: 800,
        scrollDelayMs: 0,
        maxScrollSteps: 2,
        settleMs: 0,
      },
    );

    expect(document.querySelector('img')?.getAttribute('loading')).toBe('eager');
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    expect(scrollTo).toHaveBeenCalledWith(0, 800);

    const scrollScript = buildLazyScrollScript({ profile: 'mobile' });
    const snapScript = buildSnapshotScript({ profile: 'desktop' });
    expect(scrollScript).toContain('"maxScrollSteps":8');
    expect(snapScript).toContain(CAPTURE_DOM_ATTRS.hidden);
    expect(snapScript).toContain('player.bilibili.com');
  });

  it('preserves WeChat lazy images with 1x1 SVG placeholder, visibility/opacity styles, and SVG photos', () => {
    const html = `<!doctype html>
      <html>
        <head><title>WeChat SVG Lazy Test</title></head>
        <body>
          <div id="js_content" style="visibility: hidden; opacity: 0;">
            <section style="opacity: 0;">
              <img id="wx-unloaded" src="data:image/svg+xml,%3Csvg width='1px' height='1px'/%3E" data-src="https://mmbiz.qpic.cn/mmbiz_png/unloaded/640?wx_fmt=png" data-w="1080" />
            </section>
            <svg style="background-image: url('https://mmbiz.qpic.cn/mmbiz_png/svg-photo/640?wx_fmt=png')"></svg>
            <svg><image href="https://mmbiz.qpic.cn/mmbiz_png/svg-child/640?wx_fmt=png" /></svg>
            <svg width="16" height="16" style="background-image: url('https://mmbiz.qpic.cn/tiny-icon.png')"></svg>
          </div>
        </body>
      </html>`;
    const { document } = parseHTML(html);
    Object.defineProperty(document, 'URL', {
      value: 'https://mp.weixin.qq.com/s/test',
      configurable: true,
    });

    const unloaded = document.getElementById('wx-unloaded') as unknown as Record<string, unknown>;
    unloaded.currentSrc = "data:image/svg+xml,%3Csvg width='1px' height='1px'/%3E";
    unloaded.naturalWidth = 1;
    unloaded.naturalHeight = 1;

    const snap = runSnapshotCollector(
      document,
      {
        getComputedStyle(el: Element) {
          if (el.id === 'js_content') {
            return { display: 'block', visibility: 'hidden', opacity: '0' };
          }
          if (el.tagName.toUpperCase() === 'SECTION') {
            return { display: 'block', visibility: 'visible', opacity: '0' };
          }
          return { display: 'block', visibility: 'visible', opacity: '1' };
        },
      },
      createConfig(),
    );

    expect(snap.html).toContain('https://mmbiz.qpic.cn/mmbiz_png/unloaded/640?wx_fmt=png');
    expect(snap.html).not.toContain(`${CAPTURE_DOM_ATTRS.width}="1"`);
    expect(snap.html).toContain('https://mmbiz.qpic.cn/mmbiz_png/svg-photo/640?wx_fmt=png');
    expect(snap.html).toContain('https://mmbiz.qpic.cn/mmbiz_png/svg-child/640?wx_fmt=png');
    expect(snap.html).not.toContain('tiny-icon.png');
    expect(snap.mediaHints.map((m) => m.url)).toEqual([
      'https://mmbiz.qpic.cn/mmbiz_png/unloaded/640?wx_fmt=png',
      'https://mmbiz.qpic.cn/mmbiz_png/svg-photo/640?wx_fmt=png',
      'https://mmbiz.qpic.cn/mmbiz_png/svg-child/640?wx_fmt=png',
    ]);
  });
});
