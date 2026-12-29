import { rewriteImageUrls } from '@clipopo/shared';
import { getDefaultSiteSpecs, matchSiteSpecForClean } from '@clipopo/site-specs';
import { describe, expect, it } from 'vitest';
import { clipDocument, isValidCssSelector, parseSiteSpecOverridesWithDomCheck } from './index.js';

describe('@clipopo/clip-engine', () => {
  it('validates builtin site specs and rejects invalid overrides or CSS selectors', () => {
    const specs = getDefaultSiteSpecs();
    expect(specs.length).toBeGreaterThanOrEqual(10);
    for (const spec of specs) {
      if (spec.clean) {
        expect(isValidCssSelector(spec.clean.contentSelector)).toBe(true);
      }
    }

    const parsed = parseSiteSpecOverridesWithDomCheck(
      JSON.stringify([
        { id: 'weixin', clean: { removeSelectors: ['.custom-ad'] } },
        { id: 'zhihu', clean: { contentSelector: 'div[invalid=selector' } },
        { id: 'bad', unknownProp: true },
      ]),
    );
    expect(parsed.overrides).toHaveLength(1);
    expect(parsed.errors).toHaveLength(2);
  });

  it('selects most specific matching site spec including wildcard subdomains', () => {
    const specs = getDefaultSiteSpecs();
    const xhs = matchSiteSpecForClean('https://www.xiaohongshu.com/explore/12345', specs);
    expect(xhs?.id).toBe('xiaohongshu');

    const zhihu = matchSiteSpecForClean('https://zhuanlan.zhihu.com/p/999', specs);
    expect(zhihu?.id).toBe('zhihu');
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
      getDefaultSiteSpecs(),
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
    expect(result.media).toHaveLength(1);
    expect(result.media[0]).toMatchObject({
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
      getDefaultSiteSpecs(),
    );

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    expect(result.rule).toBe('defuddle');
    expect(result.media).toMatchObject([
      { kind: 'image', sourceUrl: 'https://blog.example.org/assets/diagram.png', alt: 'Diagram' },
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
      getDefaultSiteSpecs(),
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
    expect(result.media).toMatchObject([
      {
        kind: 'image',
        sourceUrl: 'https://engineering.example.com/media/pipeline.webp',
        alt: 'Pipeline',
      },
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
      getDefaultSiteSpecs(),
    );
    expect(emptyMatch.status).toBe('no_rule');
  });

  it('extracts hydrated x.com tweet DOM generically via Defuddle built-in TwitterExtractor', async () => {
    const html = `<!doctype html>
      <html lang="zh-cn">
        <head><title>Vincent on X</title></head>
        <body>
          <main>
            <div data-testid="cellInnerDiv">
              <article data-testid="tweet">
                <div data-testid="User-Name">
                  <a href="/Vincent_AINotes"><span>Vincent AI Notes</span></a>
                  <a href="/Vincent_AINotes"><span>@Vincent_AINotes</span></a>
                </div>
                <a href="/Vincent_AINotes/status/2127281337157767573"><time datetime="2026-12-28T07:00:00.000Z">Dec 28</time></a>
                <div data-testid="tweetText"><span>A hydrated SPA tweet captured after GraphQL settled.</span></div>
                <div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/demo.jpg?format=jpg&amp;name=small" alt="Diagram" /></div>
              </article>
            </div>
          </main>
        </body>
      </html>`;

    const result = await clipDocument(
      {
        url: 'https://x.com/Vincent_AINotes/status/2127281337157767573',
        html,
      },
      getDefaultSiteSpecs(),
    );

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.markdown).toContain('A hydrated SPA tweet captured after GraphQL settled.');
    expect(result.media.some((m) => m.sourceUrl.includes('pbs.twimg.com/media/demo.jpg'))).toBe(
      true,
    );
  });
});
