import { describe, expect, it } from 'vitest';
import { clipDocument } from './clip.js';

describe('public article media', () => {
  it('preserves WeChat image-only headings and consecutive screenshots in source order', async () => {
    const images = Array.from({ length: 9 }, (_, i) => 'https://example.org/' + i + '.png');
    const result = await clipDocument({
      url: 'https://mp.weixin.qq.com/s/tutorial',
      html: `<div id="js_content">
        <h2><span><a href="https://example.org/full"><img src="${images[0]}" alt="图片"></a></span></h2>
        <h2>操作步骤</h2>
        <p>请依次查看每一步的截图。</p>
        ${images
          .slice(1)
          .map((url) => `<section><img src="${url}" alt="图片"></section>`)
          .join('')}
        <p><img src="https://example.org/end.png" alt="安装完成"></p>
      </div>`,
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.media.map((m) => m.sourceUrl)).toEqual([
      ...images,
      'https://example.org/end.png',
    ]);
    expect(result.markdown.match(/https:\/\/example\.org\/\d\.png/g)).toEqual(images);
    expect(result.markdown).toContain('https://example.org/full');
    expect(result.markdown).toContain('## 操作步骤');
    expect(result.markdown).toContain('![安装完成]');
  });

  const article = `<html><body><main><article>
    <h1>演示</h1>
    <div><p>${'在正文中有一段完整的演示，介绍如何操作软件和查看结果。'.repeat(12)}</p>
    <video src="/demo.mp4" muted loop></video>
    <iframe src="https://player.vimeo.com/video/123"></iframe></div>
    <section><h2>作者</h2><p>作者简介</p></section>
    <div><h2>继续阅读</h2><a href="/zh-Hans-CN/news/">全部</a>
      <a href="/index/a">文章一</a><video src="/card.mp4"></video>
      <a href="/index/b">文章二</a></div>
    </article></main></body></html>`;

  it('excludes only the OpenAI related-post carousel before counting players', async () => {
    const result = await clipDocument({
      url: 'https://openai.com/zh-Hans-CN/index/demo/',
      html: article,
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.diagnostics?.mediaReconciliation).toEqual({ candidateCount: 2, missing: [] });
    expect(result.media.map((m) => m.sourceUrl)).toEqual([
      'https://openai.com/demo.mp4',
      'https://player.vimeo.com/video/123',
    ]);
    expect(result.markdown).not.toContain('继续阅读');
  });

  it.each([
    ['https://example.org/index/demo/', article],
    ['https://openai.com/index/demo/', article.replace('/news/', '/details/')],
  ])('counts the last video when the site or carousel does not match %s', async (url, html) => {
    const result = await clipDocument({ url, html });
    expect(result.status).toBe('ok');
    if (result.status === 'ok')
      expect(result.diagnostics?.mediaReconciliation?.candidateCount).toBe(3);
  });
});
