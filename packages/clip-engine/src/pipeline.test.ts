import { CAPTURE_DOM_ATTRS, type SiteSpec } from '@clipopo/shared';
import { getDefaultSiteSpecs, mergeSiteSpecs } from '@clipopo/site-specs';
import { describe, expect, it } from 'vitest';
import { clipDocument } from './index.js';

describe('@clipopo/clip-engine rich media pipeline', () => {
  it('standardizes code, KaTeX math, callouts, footnotes, video, and whitelisted embeds', async () => {
    const html = `<!doctype html>
      <html>
        <head>
          <title>Modern Rich Blog Post</title>
          <meta name="author" content="Bob" />
        </head>
        <body>
          <article>
            <h1>Modern Rich Blog Post</h1>
            <p>This modern technical blog post explains audio/video sync, mathematical derivations, and clean architecture in sufficient detail.</p>
            <div ${CAPTURE_DOM_ATTRS.hidden}="1">Hidden CSS Sidebar Noise</div>
            <pre><code class="language-ts"><span class="line-number">1</span>const ok = true;</code></pre>
            <p>Inline formula: <span class="katex"><math><semantics><annotation encoding="application/x-tex">E = mc^2</annotation></semantics></math></span></p>
            <div class="callout" data-callout="tip">
              <div class="callout-title">Pro Tip</div>
              <div class="callout-content"><p>Keep media manifests separate from Markdown text.</p></div>
            </div>
            <figure>
              <img ${CAPTURE_DOM_ATTRS.src}="https://cdn.example.com/arch-hd.png" ${CAPTURE_DOM_ATTRS.width}="1200" ${CAPTURE_DOM_ATTRS.height}="800" src="/thumb.png" alt="Architecture" />
              <figcaption>System Architecture</figcaption>
            </figure>
            <img ${CAPTURE_DOM_ATTRS.width}="1" ${CAPTURE_DOM_ATTRS.height}="1" src="https://tracker.example.com/pixel.gif" alt="" />
            <video poster="/poster.jpg" title="Demo Video" ${CAPTURE_DOM_ATTRS.width}="1280" ${CAPTURE_DOM_ATTRS.height}="720">
              <source src="/media/demo.mp4" type="video/mp4" />
            </video>
            <iframe src="https://player.bilibili.com/player.html?bvid=BV1xx411c7mD" title="B站讲解"></iframe>
            <iframe src="https://ads.example.com/promo.html" title="Ad"></iframe>
            <p>Reference claim<sup><a href="#fn1" id="fnref1">1</a></sup>.</p>
            <div class="footnotes"><ol><li id="fn1"><p>Footnote explanation <a href="#fnref1">↩</a></p></li></ol></div>
          </article>
        </body>
      </html>`;

    const result = await clipDocument(
      {
        url: 'https://tech.example.com/posts/modern-blog',
        html,
        captureProfile: 'desktop',
      },
      getDefaultSiteSpecs(),
    );

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }

    expect(result.markdown).not.toContain('Hidden CSS Sidebar Noise');
    expect(result.markdown).not.toContain('tracker.example.com');
    expect(result.markdown).not.toContain('ads.example.com');
    expect(result.markdown).toContain('```ts');
    expect(result.markdown).toContain('const ok = true;');
    expect(result.markdown).toContain('$E = mc^2$');
    expect(result.markdown).toContain('> [!tip]');
    expect(result.markdown).toContain('![Architecture](https://cdn.example.com/arch-hd.png)');
    expect(result.markdown).toContain('![Demo Video](media://m2)');
    expect(result.markdown).toContain('![B站讲解](media://m3)');

    expect(result.media).toEqual([
      {
        id: 'm1',
        kind: 'image',
        sourceUrl: 'https://cdn.example.com/arch-hd.png',
        alt: 'Architecture',
        width: 1200,
        height: 800,
        status: 'pending',
      },
      {
        id: 'm2',
        kind: 'video',
        sourceUrl: 'https://tech.example.com/media/demo.mp4',
        posterUrl: 'https://tech.example.com/poster.jpg',
        title: 'Demo Video',
        width: 1280,
        height: 720,
        role: 'content',
        archiveState: 'metadata_only',
        mimeType: 'video/mp4',
        blobHash: null,
        posterBlobHash: null,
        status: 'remote_only',
      },
      {
        id: 'm3',
        kind: 'embed',
        sourceUrl: 'https://player.bilibili.com/player.html?bvid=BV1xx411c7mD',
        provider: 'bilibili',
        title: 'B站讲解',
        role: 'content',
        archiveState: 'metadata_only',
        status: 'remote_only',
      },
    ]);
  });

  it('automatically falls back to generic extraction when an override spec selector fails', async () => {
    const brokenSpec: SiteSpec = {
      id: 'custom-broken',
      label: 'Custom Broken',
      enabled: true,
      hostPatterns: ['custom.example.com'],
      urlPatterns: ['custom.example.com/*'],
      clean: {
        contentSelector: '.non-existent-selector',
      },
    };

    const bodyText =
      'Fallback protection ensures broken site CSS selectors gracefully recover via generic content extraction rather than failing hard. '.repeat(
        3,
      );
    const html = `<!doctype html>
      <html>
        <head><title>Resilient Clip</title></head>
        <body>
          <article>
            <h1>Resilient Clip</h1>
            <p>${bodyText}</p>
          </article>
        </body>
      </html>`;

    const result = await clipDocument({ url: 'https://custom.example.com/posts/1', html }, [
      brokenSpec,
    ]);

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    expect(result.rule).toBe('defuddle');
    expect(result.diagnostics).toEqual({
      strategy: 'generic',
      fallbackFrom: 'custom-broken',
    });
    expect(result.markdown).toContain('Fallback protection ensures broken site CSS selectors');
  });

  it('clamps extreme nested blockquotes and lists to max depth 4 without losing text', async () => {
    const deepQuotes =
      '<blockquote><blockquote><blockquote><blockquote><blockquote><blockquote><p>Deep quote level 6</p></blockquote></blockquote></blockquote></blockquote></blockquote></blockquote>';
    const deepLists =
      '<ul><li>L1<ul><li>L2<ul><li>L3<ul><li>L4<ul><li>L5<ul><li>L6</li></ul></li></ul></li></ul></li></ul></li></ul></li></ul>';

    const html = `<!doctype html>
      <html>
        <head><title>Depth Guard</title></head>
        <body>
          <article>
            <h1>Depth Guard</h1>
            ${deepQuotes}
            ${deepLists}
            <p>${'Sufficient surrounding prose to satisfy extraction scoring thresholds cleanly. '.repeat(3)}</p>
          </article>
        </body>
      </html>`;

    const result = await clipDocument(
      { url: 'https://depth.example.com/post', html },
      getDefaultSiteSpecs(),
    );

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    expect(result.markdown).toContain('Deep quote level 6');
    expect(result.markdown).not.toMatch(/^>\s*>\s*>\s*>\s*>/m);
    expect(result.markdown).toContain('L6');
    expect(result.markdown).not.toMatch(/^(?:\t| {2}){5}[-*]/m);
  });

  it('runs Defuddle standardization even for rule-matched Chinese sites (WeChat)', async () => {
    const html = `<!doctype html>
      <html>
        <head><title>WeChat Post</title></head>
        <body>
          <h1 id="activity-name">深入浅出局部同步</h1>
          <span id="js_name">架构师笔记</span>
          <div id="js_content">
            <p>这是一篇包含代码块与数学公式的公众号技术文章，足够长以确保完整提取。</p>
            <pre><code class="language-rust">fn main() { println!("hi"); }</code></pre>
            <img data-src="https://mmbiz.qpic.cn/mmbiz_png/abc/0" alt="封面" />
            <div id="js_pc_qr_code">扫码关注</div>
          </div>
        </body>
      </html>`;

    const result = await clipDocument(
      { url: 'https://mp.weixin.qq.com/s/test123', html },
      getDefaultSiteSpecs(),
    );

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    expect(result.rule).toBe('weixin');
    expect(result.diagnostics?.strategy).toBe('site_adapter');
    expect(result.doc.title).toBe('深入浅出局部同步');
    expect(result.doc.author).toBe('架构师笔记');
    expect(result.markdown).toContain('```rust');
    expect(result.markdown).not.toContain('扫码关注');
    expect(result.media).toMatchObject([
      { kind: 'image', sourceUrl: 'https://mmbiz.qpic.cn/mmbiz_png/abc/0', alt: '封面' },
    ]);
  });

  it('preserves all WeChat images across 1x1 SVG placeholders, frozen dimensions, hidden #js_content, and SVG/background images', async () => {
    const svgPlaceholder =
      "data:image/svg+xml,%3C%3Fxml version='1.0' encoding='UTF-8'%3F%3E%3Csvg width='1px' height='1px' viewBox='0 0 1 1' xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E";
    const html = `<!doctype html>
      <html>
        <head><title>Nano Banana 3 实测</title></head>
        <body>
          <h1 id="activity-name">Nano Banana 3 实测</h1>
          <span id="js_name">自己动动手</span>
          <div id="js_content" style="visibility: hidden; opacity: 0;">
            <p>第一段正文说明图片分割效果。</p>
            <img src="${svgPlaceholder}" data-src="https://mmbiz.qpic.cn/mmbiz_png/img1/640?wx_fmt=png" width="1" height="1" data-w="1080" ${CAPTURE_DOM_ATTRS.width}="1" ${CAPTURE_DOM_ATTRS.height}="1" alt="图1" />
            <img src="${svgPlaceholder}" ${CAPTURE_DOM_ATTRS.src}="https://mmbiz.qpic.cn/mmbiz_png/img2/640?wx_fmt=jpeg" alt="图2" />
            <section style="background-image: url('https://mmbiz.qpic.cn/mmbiz_png/bg-photo/640?wx_fmt=png'); height: 400px;"></section>
            <svg style="background-image: url('https://mmbiz.qpic.cn/mmbiz_png/svg-bg/640?wx_fmt=png')"></svg>
          </div>
        </body>
      </html>`;

    const result = await clipDocument(
      { url: 'https://mp.weixin.qq.com/s/NabEwFkOxHhRyYOk0ZgkSg', html, captureProfile: 'desktop' },
      getDefaultSiteSpecs(),
    );

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }

    expect(result.media.map((m) => m.sourceUrl)).toEqual([
      'https://mmbiz.qpic.cn/mmbiz_png/img1/640?wx_fmt=png',
      'https://mmbiz.qpic.cn/mmbiz_png/img2/640?wx_fmt=jpeg',
      'https://mmbiz.qpic.cn/mmbiz_png/bg-photo/640?wx_fmt=png',
      'https://mmbiz.qpic.cn/mmbiz_png/svg-bg/640?wx_fmt=png',
    ]);
    expect(result.media).toHaveLength(4);
    expect(result.markdown).not.toContain('data:image/svg+xml');
    expect(result.markdown).toContain('https://mmbiz.qpic.cn/mmbiz_png/img1/640?wx_fmt=png');
    expect(result.markdown).toContain('https://mmbiz.qpic.cn/mmbiz_png/img2/640?wx_fmt=jpeg');
    expect(result.markdown).toContain('https://mmbiz.qpic.cn/mmbiz_png/bg-photo/640?wx_fmt=png');
    expect(result.markdown).toContain('https://mmbiz.qpic.cn/mmbiz_png/svg-bg/640?wx_fmt=png');
  });

  it('rejects Xiaohongshu /login redirect pages and blocked login modal overlays instead of falling back to defuddle', async () => {
    const loginHtml = `<!doctype html>
      <html>
        <head><title>小红书 - 你的生活兴趣社区</title></head>
        <body>
          <div class="login-container">
            <p>可用 小红书 或 微信 扫码</p>
            <p>小红书如何扫码</p>
            <p>手机号登录</p>
            <p>新用户可直接登录</p>
          </div>
        </body>
      </html>`;

    const loginRes = await clipDocument(
      {
        url: 'https://www.xiaohongshu.com/login?redirectPath=https%3A%2F%2Fwww.xiaohongshu.com%2Fexplore%2F6b2008b1',
        html: loginHtml,
      },
      getDefaultSiteSpecs(),
    );
    expect(loginRes.status).toBe('error');

    const blockedExploreRes = await clipDocument(
      {
        url: 'https://www.xiaohongshu.com/explore/6b2008b1?xsec_token=abc',
        html: loginHtml,
      },
      getDefaultSiteSpecs(),
    );
    expect(blockedExploreRes.status).toBe('error');
  });

  it('extracts 18 Xiaohongshu LivePhotos via mediaHints, strips soft login modal, and preserves live_photo motionUrl', async () => {
    const mediaHints = Array.from({ length: 18 }, (_, i) => ({
      kind: 'live_photo' as const,
      url: `https://sns-webpic-qc.xhscdn.com/photo-${i + 1}.jpg`,
      posterUrl: `https://sns-webpic-qc.xhscdn.com/photo-${i + 1}.jpg`,
      motionUrl: `https://sns-video-bd.xhscdn.com/motion-${i + 1}.mp4`,
      alt: `实况图 ${i + 1}`,
      width: 1080,
      height: 1440,
      mimeType: 'video/mp4',
      provider: 'xiaohongshu',
    }));

    const html = `<!doctype html>
      <html>
        <head><title>18张极品氛围感实况图 喜欢可拿 - 小红书</title></head>
        <body>
          <div id="noteContainer">
            <div class="author-container"><span class="username">甜宝</span></div>
            <div class="swiper">
              <div class="swiper-slide-duplicate"><img src="https://sns-webpic-qc.xhscdn.com/dup.jpg" /></div>
              <div class="swiper-slide"><img src="https://sns-webpic-qc.xhscdn.com/photo-1.jpg" /></div>
            </div>
            <h1 id="detail-title">18张极品氛围感实况图 喜欢可拿</h1>
            <div id="detail-desc">雪夜氛围感实况图</div>
            <div class="login-modal"><p>小红书如何扫码</p><p>手机号登录</p></div>
          </div>
        </body>
      </html>`;

    const result = await clipDocument(
      {
        url: 'https://www.xiaohongshu.com/explore/6b2008b1?xsec_token=abc',
        html,
        metaHints: {
          title: '18张极品氛围感实况图 喜欢可拿',
          author: '甜宝',
          published: '2026-12-15',
          description: '雪夜氛围感实况图',
        },
        mediaHints,
      },
      getDefaultSiteSpecs(),
    );

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    expect(result.rule).toBe('xiaohongshu');
    expect(result.doc.title).toBe('18张极品氛围感实况图 喜欢可拿');
    expect(result.doc.author).toBe('甜宝');
    expect(result.doc.published).toBe('2026-12-15');
    expect(result.markdown).not.toContain('手机号登录');
    expect(result.markdown).not.toContain('dup.jpg');
    expect(result.markdown).toContain('雪夜氛围感实况图');
    expect(result.media).toHaveLength(18);
    expect(result.media?.[0]).toEqual({
      id: 'm1',
      kind: 'live_photo',
      sourceUrl: 'https://sns-webpic-qc.xhscdn.com/photo-1.jpg',
      posterUrl: 'https://sns-webpic-qc.xhscdn.com/photo-1.jpg',
      motionUrl: 'https://sns-video-bd.xhscdn.com/motion-1.mp4',
      alt: '实况图 1',
      width: 1080,
      height: 1440,
      mimeType: 'video/mp4',
      provider: 'xiaohongshu',
      blobHash: null,
      motionBlobHash: null,
      status: 'pending',
    });
    expect(result.markdown).toContain('![实况图 1](media://m1)');
    expect(result.markdown).toContain('![实况图 18](media://m18)');
  });

  it('keeps SiteAdapter preprocess active when a SiteSpec override patches WeChat selectors', async () => {
    const overriddenSpecs = mergeSiteSpecs(getDefaultSiteSpecs(), [
      {
        id: 'weixin',
        clean: {
          removeSelectors: ['.custom-override-noise'],
        },
      },
    ]);
    const svgPlaceholder = "data:image/svg+xml,%3Csvg width='1px' height='1px'/%3E";
    const html = `<!doctype html>
      <html>
        <body>
          <h1 id="activity-name">Stale Rule Compat</h1>
          <div id="js_content" style="visibility: hidden;">
            <p>文章正文需要保留。</p>
            <div class="custom-override-noise">Extra ad</div>
            <img src="${svgPlaceholder}" data-src="https://mmbiz.qpic.cn/mmbiz_png/stale-ok/640?wx_fmt=png" width="1" height="1" data-w="800" />
          </div>
        </body>
      </html>`;

    const result = await clipDocument(
      { url: 'https://mp.weixin.qq.com/s/stale-test', html },
      overriddenSpecs,
    );
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    expect(result.diagnostics?.strategy).toBe('site_adapter');
    expect(result.markdown).not.toContain('Extra ad');
    expect(result.media).toMatchObject([
      { kind: 'image', sourceUrl: 'https://mmbiz.qpic.cn/mmbiz_png/stale-ok/640?wx_fmt=png' },
    ]);
  });

  it('marks decorative looping videos, content video archiveState, and wistia/loom embeds', async () => {
    const html = `<!doctype html>
      <html>
        <head><title>Media Roles Test</title></head>
        <body>
          <article>
            <h1>Media Roles Test</h1>
            <p>${'Detailed article paragraph describing product demos and embedded clips. '.repeat(3)}</p>
            <video autoplay muted loop src="https://cdn.example.com/anim.mp4" ${CAPTURE_DOM_ATTRS.mediaDuration}="5.2" ${CAPTURE_DOM_ATTRS.mediaDecorative}="1"></video>
            <video controls src="https://cdn.example.com/keynote.mp4" ${CAPTURE_DOM_ATTRS.mediaDuration}="320"></video>
            <iframe src="https://fast.wistia.net/embed/iframe/w1" title="Wistia"></iframe>
            <iframe src="https://www.loom.com/embed/l1" title="Loom"></iframe>
          </article>
        </body>
      </html>`;

    const result = await clipDocument(
      { url: 'https://blog.example.com/demos', html },
      getDefaultSiteSpecs(),
    );
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;

    const anim = result.media.find((m) => m.sourceUrl.includes('anim.mp4'));
    const keynote = result.media.find((m) => m.sourceUrl.includes('keynote.mp4'));
    const wistia = result.media.find((m) => m.provider === 'wistia');
    const loom = result.media.find((m) => m.provider === 'loom');

    expect(anim).toMatchObject({ role: 'decorative', durationSec: 5.2 });
    expect(anim?.archiveState).toBeUndefined();
    expect(keynote).toMatchObject({
      role: 'content',
      archiveState: 'metadata_only',
      durationSec: 320,
    });
    expect(wistia).toMatchObject({ kind: 'embed', role: 'content', archiveState: 'metadata_only' });
    expect(loom).toMatchObject({ kind: 'embed', role: 'content', archiveState: 'metadata_only' });
  });
});
