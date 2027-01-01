import { describe, expect, it } from 'vitest';
import { clipDocument } from './clip.js';

const url = 'https://linux.do/t/topic/123';
const lightbox = (n: number) => `<div class="lightbox-wrapper">
  <a class="lightbox" href="//cdn.example.org/original/${n}.jpeg" title="截图 ${n}">
    <img alt="截图 ${n}" src="/thumb/${n}.jpeg" data-clipopo-src="/frozen/${n}.jpeg"
      srcset="/small/${n}.jpeg 1x, /large/${n}.jpeg 2x" width="400" height="300">
    <div class="meta"><span class="filename">第 ${n} 步</span>
      <span class="informations">800×600 42 KB</span></div>
  </a>
</div>`;
const topic = (body: string) => `<html><head><meta name="generator" content="Discourse 3">
  </head><body><h1 class="fancy-title">安装指南</h1>
  <div class="topic-post topic-owner"><div class="cooked">${body}</div></div>
  </body></html>`;

describe('Discourse lightboxes', () => {
  it('keeps original images and captions in order without wrapping Markdown links', async () => {
    const steps = [1, 2, 3, 4];
    const originals = steps.map((n) => `https://cdn.example.org/original/${n}.jpeg`);
    const html = topic(`<p>开始</p>${steps.map(lightbox).join('')}<p>结束</p>`);
    const result = await clipDocument({ url, html }, undefined, {
      imageMap: new Map(originals.map((src, i) => [src, `assets/${i + 1}.jpeg`])),
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.rule).toBe('discourse');
    expect(result.media.map((item) => item.sourceUrl)).toEqual(originals);
    expect(result.markdown).toBe(
      [
        '开始',
        ...steps.flatMap((n) => [`![截图 ${n}](assets/${n}.jpeg)`, `第 ${n} 步`]),
        '结束',
      ].join('\n\n'),
    );
  });

  it('retains an available image and explicit caption when the original is not a web URL', async () => {
    const html = topic(`<div class="lightbox-wrapper"><a class="lightbox" href="#preview">
      <img src="/preview.jpg" alt="预览"><div class="meta"><span class="filename">pic.jpg</span></div>
    </a><figcaption>当前界面</figcaption></div>`);
    const result = await clipDocument({ url, html });
    expect(result.status).toBe('ok');
    if (result.status === 'ok')
      expect(result.markdown).toBe('![预览](https://linux.do/preview.jpg)\n\n当前界面');
  });

  it('keeps ordinary links and linked images in a Discourse post', async () => {
    const html = topic(`<p><a href="/docs">说明</a></p>
      <p><a href="/project"><img src="/icon.png" alt="项目"></a></p>`);
    const result = await clipDocument({ url, html });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.markdown).toContain('[说明](https://linux.do/docs)');
    expect(result.markdown).toContain(
      '[![项目](https://linux.do/icon.png)](https://linux.do/project)',
    );
  });
});
