import { CAPTURE_DOM_ATTRS } from '@clipopo/shared';
import { DEFAULT_CHALLENGE_TITLE_PATTERNS, matchSiteSpecForCapture } from '@clipopo/site-specs';
import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import {
  CAPTURE_ENGINE_VERSION,
  DESKTOP_CAPTURE_OPTIONS,
  MOBILE_CAPTURE_OPTIONS,
  buildDismissModalScript,
  buildLazyScrollScript,
  buildProbeScript,
  buildSnapshotScript,
  buildStateExtractorScript,
  detectChallengeSignature,
  resolveCaptureOptions,
  runDismissSoftModals,
  runLazyScroll,
  runPageProbe,
  runPageStateExtractor,
  runSnapshotCollector,
  scrollOptionsForPreset,
  type ProbeScriptConfig,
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
    expect(CAPTURE_ENGINE_VERSION).toBe('0.2.0');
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
          <meta name="csrf-token" content="test-form-token" />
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
    expect(snap.html).not.toContain('test-form-token');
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
        role: 'content',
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

  it('freezes runtime playback flags, usable sources and lazy embeds without mutating the page', () => {
    const { document } = parseHTML(`<html><head></head><body>
      <video id="demo" src="blob:local" data-poster="/demo.jpg">
        <source src="blob:second" /><source src="/real.mp4" />
      </video>
      <iframe src="about:blank" data-src="https://player.vimeo.com/video/123"></iframe>
      <iframe data-src="https://not-vimeo.com/ads"></iframe>
      <div class="video-player" data-video-src="/trailer.mp4"></div>
    </body></html>`);
    Object.defineProperty(document, 'URL', { value: 'https://blog.example.org/post' });
    const video = document.querySelector('video')!;
    Object.assign(video, {
      currentSrc: 'blob:local',
      autoplay: true,
      muted: true,
      loop: true,
      controls: true,
      duration: 11.2,
      videoWidth: 720,
      videoHeight: 400,
    });
    const before = document.documentElement.outerHTML;
    const snap = runSnapshotCollector(document, {}, createConfig());
    const copy = parseHTML(snap.html).document;
    expect(document.documentElement.outerHTML).toBe(before);
    expect(copy.querySelector('video[controls][muted][autoplay][loop]')).not.toBeNull();
    expect(copy.querySelector('[data-video-src]')?.getAttribute('data-video-src')).toBe(
      '/trailer.mp4',
    );
    expect(snap.mediaHints).toMatchObject([
      {
        kind: 'video',
        url: 'https://blog.example.org/real.mp4',
        posterUrl: 'https://blog.example.org/demo.jpg',
        width: 720,
        height: 400,
        durationSec: 11.2,
        role: 'content',
      },
      { kind: 'embed', url: 'https://player.vimeo.com/video/123', provider: 'vimeo' },
    ]);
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

  it('resolves site capture specs and scroll presets cleanly', () => {
    const xhs = matchSiteSpecForCapture('https://xhslink.com/o/6q8Lri9pGMr');
    expect(xhs.id).toBe('xiaohongshu');
    expect(scrollOptionsForPreset(xhs.capture?.scrollPreset ?? 'default').maxScrollSteps).toBe(4);

    const xhsMain = matchSiteSpecForCapture('https://www.xiaohongshu.com/explore/123');
    expect(xhsMain.id).toBe('xiaohongshu');

    const weixin = matchSiteSpecForCapture('https://mp.weixin.qq.com/s/NabEwFkOxHhRyYOk0ZgkSg');
    expect(weixin.id).toBe('weixin');
    expect(scrollOptionsForPreset(weixin.capture?.scrollPreset ?? 'default').maxScrollSteps).toBe(
      60,
    );

    const zhihu = matchSiteSpecForCapture('https://zhuanlan.zhihu.com/p/123');
    expect(zhihu.id).toBe('zhihu');

    const generic = matchSiteSpecForCapture('https://blog.example.com/post');
    expect(generic.id).toBe('generic');
  });

  it('distinguishes transient redirect, soft modal overlay, hard login wall, and Cloudflare challenge', () => {
    const xhsSpec = matchSiteSpecForCapture('https://www.xiaohongshu.com/login');

    const { document: loginDoc } = parseHTML(
      '<html><head><title>小红书</title></head><body><div class="login-container">小红书如何扫码 手机号登录</div></body></html>',
    );
    const loginUrl =
      'https://www.xiaohongshu.com/login?redirectPath=https%3A%2F%2Fwww.xiaohongshu.com%2Fexplore%2F123%3Fxsec_token%3Dabc';
    Object.defineProperty(loginDoc, 'URL', { value: loginUrl, configurable: true });

    const probeScript = buildProbeScript(xhsSpec, { allowTransientWait: true });
    expect(probeScript).toContain('soft_modal_overlay');

    const transientProbe = runPageProbe(
      loginDoc,
      { location: { href: loginUrl, pathname: '/login' } },
      {
        specId: xhsSpec.id,
        readySelectors: xhsSpec.capture?.readySelectors ?? [],
        minReadyTextLength: xhsSpec.capture?.minReadyTextLength ?? 1,
        transientPathPrefixes: xhsSpec.capture?.transientPathPrefixes ?? [],
        softModalCloseSelectors: xhsSpec.gates?.softModalCloseSelectors ?? [],
        softModalContainerSelectors: xhsSpec.gates?.softModalContainerSelectors ?? [],
        hardLoginPathPrefixes: xhsSpec.gates?.hardLoginPathPrefixes ?? [],
        hardLoginSelectors: xhsSpec.gates?.hardLoginSelectors ?? [],
        hardLoginTexts: xhsSpec.gates?.hardLoginTexts ?? [],
        challengeTitlePatterns: [],
        challengeHtmlPatterns: [],
        allowTransientWait: true,
      },
    );
    expect(transientProbe.contentReady).toBe(false);
    expect(transientProbe.gate?.kind).toBe('transient_wait');
    expect(transientProbe.redirectTargetUrl).toBe(
      'https://www.xiaohongshu.com/explore/123?xsec_token=abc',
    );

    const hardProbe = runPageProbe(
      loginDoc,
      { location: { href: loginUrl, pathname: '/login' } },
      {
        specId: xhsSpec.id,
        readySelectors: xhsSpec.capture?.readySelectors ?? [],
        minReadyTextLength: xhsSpec.capture?.minReadyTextLength ?? 1,
        transientPathPrefixes: xhsSpec.capture?.transientPathPrefixes ?? [],
        softModalCloseSelectors: xhsSpec.gates?.softModalCloseSelectors ?? [],
        softModalContainerSelectors: xhsSpec.gates?.softModalContainerSelectors ?? [],
        hardLoginPathPrefixes: xhsSpec.gates?.hardLoginPathPrefixes ?? [],
        hardLoginSelectors: xhsSpec.gates?.hardLoginSelectors ?? [],
        hardLoginTexts: xhsSpec.gates?.hardLoginTexts ?? [],
        challengeTitlePatterns: [],
        challengeHtmlPatterns: [],
        allowTransientWait: false,
      },
    );
    expect(hardProbe.gate?.kind).toBe('login_wall');

    const { document: noteDoc } = parseHTML(
      '<html><body><div id="noteContainer"><p>18张实况图</p></div><div class="login-modal"><button class="close-button">X</button></div></body></html>',
    );
    const exploreUrl = 'https://www.xiaohongshu.com/explore/123';
    Object.defineProperty(noteDoc, 'URL', { value: exploreUrl, configurable: true });
    const softProbe = runPageProbe(
      noteDoc,
      { location: { href: exploreUrl, pathname: '/explore/123' } },
      {
        specId: xhsSpec.id,
        readySelectors: xhsSpec.capture?.readySelectors ?? [],
        minReadyTextLength: 1,
        transientPathPrefixes: [],
        softModalCloseSelectors: xhsSpec.gates?.softModalCloseSelectors ?? [],
        softModalContainerSelectors: xhsSpec.gates?.softModalContainerSelectors ?? [],
        hardLoginPathPrefixes: xhsSpec.gates?.hardLoginPathPrefixes ?? [],
        hardLoginSelectors: xhsSpec.gates?.hardLoginSelectors ?? [],
        hardLoginTexts: xhsSpec.gates?.hardLoginTexts ?? [],
        challengeTitlePatterns: [],
        challengeHtmlPatterns: [],
        allowTransientWait: false,
      },
    );
    expect(softProbe.contentReady).toBe(true);
    expect(softProbe.gate?.kind).toBe('soft_modal');

    const dismissed = runDismissSoftModals(noteDoc, {
      closeSelectors: xhsSpec.gates?.softModalCloseSelectors ?? [],
      containerSelectors: xhsSpec.gates?.softModalContainerSelectors ?? [],
    });
    expect(dismissed).toBeGreaterThan(0);
    expect(noteDoc.querySelector('.login-modal')).toBeNull();
    expect(buildDismissModalScript(xhsSpec)).toContain('.login-modal');

    const { document: cfDoc } = parseHTML(
      '<html><head><title>Just a moment...</title></head><body><div class="cf-turnstile"></div></body></html>',
    );
    const cfProbe = runPageProbe(
      cfDoc,
      { location: { href: 'https://example.com', pathname: '/' } },
      {
        specId: 'generic',
        readySelectors: ['article'],
        minReadyTextLength: 40,
        transientPathPrefixes: [],
        softModalCloseSelectors: [],
        softModalContainerSelectors: [],
        hardLoginPathPrefixes: [],
        hardLoginSelectors: [],
        hardLoginTexts: [],
        challengeTitlePatterns: ['Just a moment'],
        challengeHtmlPatterns: ['cf-turnstile'],
        allowTransientWait: false,
      },
    );
    expect(cfProbe.gate?.kind).toBe('challenge');
  });

  const probeConfig: ProbeScriptConfig = {
    specId: 'generic',
    readySelectors: [],
    minReadyTextLength: 1,
    transientPathPrefixes: [],
    softModalCloseSelectors: [],
    softModalContainerSelectors: [],
    hardLoginPathPrefixes: [],
    hardLoginSelectors: [],
    hardLoginTexts: [],
    challengeTitlePatterns: [],
    challengeHtmlPatterns: [],
    allowTransientWait: false,
  };

  it('flags Cloudflare interstitial pages even when generic body text looks content-ready', () => {
    // V2EX 风格 Managed Challenge：正文文字量足以让 generic 判定 contentReady，
    // 但强特征元素存在时必须优先判为 challenge，绝不允许拦截页被当正文采集。
    const { document: cfDoc } = parseHTML(
      `<html><head><title>Just a moment...</title></head><body><div id="challenge-running"></div><form id="challenge-form" action="/cdn-cgi/l"></form><p>${'正在检查站点连接是否安全，请稍候。'.repeat(10)}</p></body></html>`,
    );
    const cfProbe = runPageProbe(
      cfDoc,
      { location: { href: 'https://www.v2ex.com/t/1262135', pathname: '/t/1262135' } },
      probeConfig,
    );
    expect(cfProbe.gate?.kind).toBe('challenge');
    expect(cfProbe.gate?.reason).toBe('cf_interstitial');

    // 普通页面内嵌 Turnstile 组件（弱特征）不得误判为拦截页
    const { document: okDoc } = parseHTML(
      `<html><head><title>正常文章</title></head><body><article><p>${'这是一篇正常的文章正文内容，用于验证不会被误判。'.repeat(12)}</p><div class="cf-turnstile"></div></article></body></html>`,
    );
    Object.defineProperty(okDoc, 'readyState', { value: 'complete', configurable: true });
    const okProbe = runPageProbe(
      okDoc,
      { location: { href: 'https://example.com/post', pathname: '/post' } },
      probeConfig,
    );
    expect(okProbe.contentReady).toBe(true);
    expect(okProbe.gate).toBeNull();
  });

  it('requires the visible first post on Linux.do and distinguishes it from a verification page', () => {
    const topic =
      '<div id="topic-title"><h1>公开主题</h1></div><article id="post_1"><div class="cooked">已经显示的主帖</div></article>';
    const url = 'https://linux.do/t/topic/3353039';
    const checkTopic = (body: string, title = '公开主题', flag = true) => {
      const { document } = parseHTML(
        `<html><head><title>${title}</title></head><body>${body}</body></html>`,
      );
      Object.defineProperty(document, 'readyState', { value: 'complete' });
      const win = { location: { href: url }, _cf_chl_opt: flag };
      return runPageProbe(document, win, {
        ...probeConfig,
        challengeTitlePatterns: DEFAULT_CHALLENGE_TITLE_PATTERNS,
      });
    };
    expect(checkTopic(topic).gate).toBeNull();
    expect(checkTopic(topic.replace('已经显示的主帖', '<img src="/photo.jpg">')).contentReady).toBe(
      true,
    );
    expect(checkTopic('页面加载中', '公开主题', false).contentReady).toBe(false);
    expect(checkTopic(topic.replace('已经显示的主帖', ''), '公开主题', false).contentReady).toBe(
      false,
    );
    expect(checkTopic('页面加载中').gate?.kind).toBe('challenge');
    expect(checkTopic(`<div hidden>${topic}</div>`).gate?.kind).toBe('challenge');
    expect(checkTopic(topic, 'Just a moment...').gate?.kind).toBe('challenge');
    expect(checkTopic(topic + '<form id="challenge-form"></form>').gate?.kind).toBe('challenge');
    expect(checkTopic(topic + '本网站使用安全服务防护恶意自动程序').gate?.kind).toBe('challenge');
  });

  it('detects challenge signatures in captured DOM without flagging normal pages', () => {
    // Cloudflare 2025+ 混淆拦截页（真实 DOM 结构节选，id/class 已随机化，无稳定选择器）
    const obfuscatedHtml = [
      '<!doctype html><html lang="zh-cn" dir="ltr"><head>',
      '<meta http-equiv="content-security-policy" content="default-src \'none\'; script-src \'nonce-x\' https://challenges.cloudflare.com;">',
      '<meta http-equiv="refresh" content="360"></head><body>',
      '<div class="main-wrapper _2824359339e9021e1f4e1bbf" role="main"><div class="main-content">',
      '<h1>www.v2ex.com</h1></div>',
      '<h2 id="_ec1eb69aceb77433fbc2a013">正在进行安全验证</h2>',
      '<p id="_edfb4d880def4411a14d1026">本网站使用安全服务防护恶意自动程序。在验证您不是自动程序期间，将显示此页面。</p>',
      '</div></div>',
      '<div class="footer"><a href="https://www.cloudflare.com?utm_source=challenge&amp;utm_campaign=l">Cloudflare</a></div>',
      '</body></html>',
    ].join('');
    expect(detectChallengeSignature(obfuscatedHtml, '')).toBe('utm_source=challenge');
    expect(
      detectChallengeSignature(obfuscatedHtml.replace(/utm_source=challenge&amp;[^"]*/, ''), ''),
    ).toBe('cf_interstitial_text');
    expect(detectChallengeSignature('<script>window._cf_chlOpt={}</script>', '')).toBe(
      '_cf_chlOpt',
    );
    expect(detectChallengeSignature('<form id="challenge-form"></form>', '')).toBe(
      'challenge-form',
    );
    expect(detectChallengeSignature('<body></body>', '请稍候…')).toBe('title:请稍候…');
    expect(detectChallengeSignature('<body></body>', 'Just a moment...')).toBe(
      'title:Just a moment...',
    );
    expect(detectChallengeSignature('<body></body>', 'Attention Required! | Cloudflare')).toBe(
      'title:Attention Required! | Cloudflare',
    );

    // 普通页面：携带 JS Detections 脚本 / 内嵌 Turnstile 组件 → 刻意不参与判定，绝不误伤
    const normalHtml =
      '<html><head><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></head><body><article><h1>正常文章</h1><p>正文内容。</p><div class="cf-turnstile"></div></article></body></html>';
    expect(detectChallengeSignature(normalHtml, '正常文章标题')).toBeNull();
    // 含"请稍候"前缀的普通标题不应被整句精确匹配误伤
    expect(detectChallengeSignature('<body>正文</body>', '请稍候，精彩即将开始')).toBeNull();
  });

  it('extracts Xiaohongshu __INITIAL_STATE__ 18 LivePhotos, metadata, and video notes cleanly', () => {
    const xhsSpec = matchSiteSpecForCapture('https://www.xiaohongshu.com/explore/6b2008b1');
    const { document } = parseHTML('<html><body></body></html>');
    Object.defineProperty(document, 'URL', {
      value: 'https://www.xiaohongshu.com/explore/6b2008b1?xsec_token=abc',
      configurable: true,
    });

    const imageList = Array.from({ length: 18 }, (_, i) => ({
      urlDefault: `http://sns-webpic-qc.xhscdn.com/img-${i + 1}.jpg`,
      width: 1080,
      height: 1440,
      livePhoto: true,
      stream: {
        h264: [{ masterUrl: `http://sns-video-bd.xhscdn.com/motion-${i + 1}.mp4` }],
      },
    }));

    const stateWin = {
      __INITIAL_STATE__: {
        note: {
          noteDetailMap: {
            _value: {
              '6b2008b1': {
                note: {
                  title: '18张极品氛围感实况图 喜欢可拿',
                  desc: '雪夜实况\n#实况图',
                  time: 1797324420000,
                  user: { nickname: '甜宝' },
                  imageList,
                },
              },
            },
          },
        },
      },
    };

    const extracted = runPageStateExtractor(document, stateWin, {
      extractorId: xhsSpec.capture?.stateExtractorId,
      maxMediaHints: 200,
    });

    expect(extracted.metaHints.title).toBe('18张极品氛围感实况图 喜欢可拿');
    expect(extracted.metaHints.author).toBe('甜宝');
    expect(extracted.metaHints.published).toBe('2026-12-15');
    expect(extracted.metaHints.description).toContain('雪夜实况');
    expect(extracted.mediaHints).toHaveLength(18);
    expect(extracted.mediaHints[0]).toEqual({
      kind: 'live_photo',
      url: 'https://sns-webpic-qc.xhscdn.com/img-1.jpg',
      posterUrl: 'https://sns-webpic-qc.xhscdn.com/img-1.jpg',
      motionUrl: 'https://sns-video-bd.xhscdn.com/motion-1.mp4',
      alt: '实况图 1',
      width: 1080,
      height: 1440,
      mimeType: 'video/mp4',
      provider: 'xiaohongshu',
    });

    const videoWin = {
      __INITIAL_STATE__: {
        note: {
          noteDetailMap: {
            '6b2008b1': {
              note: {
                type: 'video',
                title: 'Video Note',
                imageList: [{ urlDefault: 'http://sns-webpic-qc.xhscdn.com/cover.jpg' }],
                video: {
                  media: {
                    stream: {
                      h264: [{ masterUrl: 'http://sns-video-bd.xhscdn.com/full.mp4' }],
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    const videoExtracted = runPageStateExtractor(document, videoWin, {
      extractorId: xhsSpec.capture?.stateExtractorId,
      maxMediaHints: 200,
    });
    expect(videoExtracted.mediaHints).toEqual([
      {
        kind: 'video',
        url: 'https://sns-video-bd.xhscdn.com/full.mp4',
        posterUrl: 'https://sns-webpic-qc.xhscdn.com/cover.jpg',
        title: 'Video Note',
        mimeType: 'video/mp4',
        provider: 'xiaohongshu',
      },
    ]);
    expect(buildStateExtractorScript(xhsSpec)).toContain('__INITIAL_STATE__');

    const unknownExtracted = runPageStateExtractor(document, stateWin, {
      extractorId: 'non_existent_site',
      maxMediaHints: 200,
    });
    expect(unknownExtracted).toEqual({ metaHints: {}, mediaHints: [] });
    const genericSpec = matchSiteSpecForCapture('https://example.com');
    expect(buildStateExtractorScript(genericSpec)).not.toContain('__INITIAL_STATE__');
  });

  it('classifies decorative looping videos, records duration, and preserves wistia/loom embeds', () => {
    const html = `<!doctype html>
      <html>
        <head><title>Embedded Video Blog</title></head>
        <body>
          <video id="deco" autoplay muted loop playsinline src="https://cdn.example.com/loop.mp4"></video>
          <video id="content" controls src="https://cdn.example.com/talk.mp4"></video>
          <iframe src="https://fast.wistia.net/embed/iframe/abc123" title="Wistia Demo"></iframe>
          <iframe src="https://www.loom.com/embed/xyz789" title="Loom Walkthrough"></iframe>
        </body>
      </html>`;
    const { document } = parseHTML(html);
    Object.defineProperty(document, 'URL', {
      value: 'https://blog.example.com/post',
      configurable: true,
    });
    const deco = document.getElementById('deco') as unknown as Record<string, unknown>;
    deco.duration = 6.4;
    const content = document.getElementById('content') as unknown as Record<string, unknown>;
    content.duration = 120.2;

    const snap = runSnapshotCollector(document, {}, createConfig());
    const decoHint = snap.mediaHints.find((h) => h.url === 'https://cdn.example.com/loop.mp4');
    const contentHint = snap.mediaHints.find((h) => h.url === 'https://cdn.example.com/talk.mp4');
    const wistiaHint = snap.mediaHints.find((h) => h.provider === 'wistia');
    const loomHint = snap.mediaHints.find((h) => h.provider === 'loom');

    expect(decoHint).toMatchObject({ role: 'decorative', durationSec: 6.4 });
    expect(contentHint).toMatchObject({ role: 'content', durationSec: 120.2 });
    expect(wistiaHint?.url).toBe('https://fast.wistia.net/embed/iframe/abc123');
    expect(loomHint?.url).toBe('https://www.loom.com/embed/xyz789');
  });
});
