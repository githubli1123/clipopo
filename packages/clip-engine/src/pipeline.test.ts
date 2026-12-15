import { CAPTURE_DOM_ATTRS, type CleanRule } from '@clipopo/shared';
import { describe, expect, it } from 'vitest';
import { clipDocument, getDefaultRules } from './index.js';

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
      getDefaultRules(),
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

    expect(result.usedImages).toEqual([
      { url: 'https://cdn.example.com/arch-hd.png', alt: 'Architecture' },
    ]);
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
        status: 'remote_only',
      },
    ]);
  });

  it('automatically falls back to generic extraction when an override rule selector fails', async () => {
    const brokenRule: CleanRule = {
      match: 'custom.example.com/*',
      name: 'custom-broken',
      content: '.non-existent-selector',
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
      brokenRule,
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
      getDefaultRules(),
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
      getDefaultRules(),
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
    expect(result.usedImages).toEqual([
      { url: 'https://mmbiz.qpic.cn/mmbiz_png/abc/0', alt: '封面' },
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
      getDefaultRules(),
    );

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }

    expect(result.usedImages.map((i) => i.url)).toEqual([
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
});
