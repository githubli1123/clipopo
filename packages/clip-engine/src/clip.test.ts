import { describe, expect, it } from 'vitest';
import {
  clipDocument,
  getDefaultRules,
  parseRulesJson,
  rewriteImageUrls,
  rewriteMediaRefs,
  selectRule,
  validateRule,
} from './index.js';

describe('@clipopo/clip-engine', () => {
  it('validates all builtin rules cleanly', () => {
    const rules = getDefaultRules();
    expect(rules.length).toBeGreaterThanOrEqual(9);
    for (const rule of rules) {
      expect(validateRule(rule)).toBeNull();
    }
  });

  it('rejects malformed or unsafe rules in validateRule and parseRulesJson', () => {
    expect(
      validateRule({
        match: 'zhihu.com',
        contnet: '.bad-typo',
        content: 'article',
      }),
    ).not.toBeNull();

    expect(
      validateRule({
        match: 'zhihu.com',
        content: 'div[invalid=selector',
      }),
    ).not.toBeNull();

    const parsed = parseRulesJson(
      JSON.stringify([
        { match: 'example.com/posts/*', name: 'ex', content: 'article' },
        { match: 'bad', content: 'article' },
      ]),
    );
    expect(parsed.rules).toHaveLength(1);
    expect(parsed.errors).toHaveLength(1);
  });

  it('selects most specific matching rule including wildcard subdomains', () => {
    const rules = getDefaultRules();
    const xhs = selectRule('https://www.xiaohongshu.com/explore/12345', rules);
    expect(xhs?.name).toBe('xiaohongshu');

    const zhihu = selectRule('https://zhuanlan.zhihu.com/p/999', rules);
    expect(zhihu?.name).toBe('zhihu');
  });

  it('cleans zhihu article via site adapter, strips noise, extracts lazy images and rewrites to blob://', async () => {
    const html = `<!doctype html>
      <html>
        <head>
          <title>WebRTC有前途吗？ - 知乎</title>
          <meta property="og:site_name" content="知乎" />
          <meta name="author" content="bmpi" />
        </head>
        <body>
          <div class="Post-RichTextContainer">
            <div class="Post-SideActions"><button>赞同 123</button></div>
            <h2>为什么要做这件事</h2>
            <p>最初的动机很简单，使用 <code>free4.chat</code> 直接开会。</p>
            <img data-actualsrc="https://picx.zhimg.com/v2-abc.png" alt="架构图" />
            <div class="ContentItem-actions">点赞 分享</div>
          </div>
        </body>
      </html>`;

    const result = await clipDocument(
      {
        url: 'https://zhuanlan.zhihu.com/p/123456',
        html,
      },
      getDefaultRules(),
    );

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }

    expect(result.rule).toBe('zhihu');
    expect(result.diagnostics?.strategy).toBe('site_adapter');
    expect(result.doc.title).toBe('WebRTC有前途吗？');
    expect(result.doc.author).toBe('bmpi');
    expect(result.markdown).toContain('## 为什么要做这件事');
    expect(result.markdown).toContain('`free4.chat`');
    expect(result.markdown).not.toContain('赞同 123');
    expect(result.markdown).not.toContain('点赞 分享');
    expect(result.usedImages).toEqual([
      { url: 'https://picx.zhimg.com/v2-abc.png', alt: '架构图' },
    ]);
    expect(result.media?.[0]).toMatchObject({
      id: 'm1',
      kind: 'image',
      sourceUrl: 'https://picx.zhimg.com/v2-abc.png',
      alt: '架构图',
      status: 'pending',
    });

    const rewritten = rewriteImageUrls(
      result.markdown,
      new Map([['https://picx.zhimg.com/v2-abc.png', `blob://${'a'.repeat(64)}`]]),
    );
    expect(rewritten).toContain(`![架构图](blob://${'a'.repeat(64)})`);

    const mediaRewritten = rewriteMediaRefs(
      '![Demo](media://m2)',
      new Map([['m2', 'assets/m2.mp4']]),
    );
    expect(mediaRewritten).toBe('![Demo](assets/m2.mp4)');
  });

  it('falls back to Defuddle for unknown domains and absolutizes relative images', async () => {
    const longText =
      'Local-first software keeps primary state on the user device so reading and editing stay instant even when offline. '.repeat(
        3,
      );
    const html = `<!doctype html>
      <html>
        <head><title>Local-First Guide</title></head>
        <body>
          <nav>Home | Docs | Login</nav>
          <article>
            <h1>Local-First Guide</h1>
            <p>${longText}</p>
            <img src="/assets/diagram.png" alt="Diagram" />
          </article>
        </body>
      </html>`;

    const result = await clipDocument(
      {
        url: 'https://blog.example.org/posts/local-first',
        html,
      },
      getDefaultRules(),
    );

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    expect(result.rule).toBe('defuddle');
    expect(result.usedImages).toEqual([
      { url: 'https://blog.example.org/assets/diagram.png', alt: 'Diagram' },
    ]);
  });

  it('extracts lazy data-src images, code blocks, and strips footer noise via Defuddle', async () => {
    const bodyText =
      'Modern web clipping extracts clean article structure while ignoring navigation chrome, comment sections, and promotional sidebars. '.repeat(
        3,
      );
    const html = `<!doctype html>
      <html>
        <head>
          <title>Clean Clipping Architecture</title>
          <meta name="author" content="Alice" />
        </head>
        <body>
          <header><nav><a href="/home">Home</a><a href="/about">About</a></nav></header>
          <main>
            <article>
              <h1>Clean Clipping Architecture</h1>
              <h2>Extraction Pipeline</h2>
              <p>${bodyText}</p>
              <pre><code class="language-ts">export const answer = 42;</code></pre>
              <img data-src="/media/pipeline.webp" alt="Pipeline" />
            </article>
          </main>
          <footer>Copyright 2026 Example Corp</footer>
        </body>
      </html>`;

    const result = await clipDocument(
      {
        url: 'https://engineering.example.com/posts/clipping',
        html,
      },
      getDefaultRules(),
    );

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    expect(result.rule).toBe('defuddle');
    expect(result.doc.author).toBe('Alice');
    expect(result.markdown).toContain('## Extraction Pipeline');
    expect(result.markdown).toContain('```ts\nexport const answer = 42;\n```');
    expect(result.markdown).not.toContain('Copyright 2026');
    expect(result.usedImages).toEqual([
      { url: 'https://engineering.example.com/media/pipeline.webp', alt: 'Pipeline' },
    ]);
  });

  it('returns error on invalid URL or empty HTML and no_rule when content is empty', async () => {
    const badUrl = await clipDocument({ url: 'ftp://example.com', html: '<p>hi</p>' }, []);
    expect(badUrl.status).toBe('error');

    const emptyHtml = await clipDocument({ url: 'https://example.com', html: '   ' }, []);
    expect(emptyHtml.status).toBe('error');

    const emptyMatch = await clipDocument(
      {
        url: 'https://zhuanlan.zhihu.com/p/1',
        html: '<html><body><div class="Post-RichTextContainer"></div></body></html>',
      },
      getDefaultRules(),
    );
    expect(emptyMatch.status).toBe('no_rule');
  });
});
