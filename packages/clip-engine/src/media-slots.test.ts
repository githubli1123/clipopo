import type { CleanRequest, SiteSpec } from '@clipopo/shared';
import { assert, describe, expect, it } from 'vitest';
import { clipDocument, defaultStandardizer, type StandardizerEngine } from './index.js';

const url = 'https://blog.example.org/post';
const text =
  '<p>' +
  'This article shows how to embed multiple clips alongside still images and live photos. '.repeat(
    4,
  ) +
  '</p>';
const page = (body: string) =>
  `<html><head><title>Demo</title></head><body><article>${text}${body}${text}</article></body></html>`;
const spec: SiteSpec = {
  id: 'demo',
  label: 'Demo',
  enabled: true,
  hostPatterns: ['blog.example.org'],
  clean: { contentSelector: 'article' },
};

const mixed: CleanRequest = {
  url,
  html: page(`
    <img src="/first.jpg" alt="First" />
    <figure><video controls src="/demo.mp4" poster="/poster.jpg" title="Video one"></video><figcaption>Demo caption</figcaption></figure>
    <img src="/live.jpg" alt="Motion" />
    <div class="video-player" data-video-src="/second.mp4" data-poster="/cover.jpg"></div>
    <iframe src="https://www.youtube.com/embed/123" title="YouTube"></iframe>
    <img src="/last.jpg" alt="Last" />`),
  mediaHints: [
    {
      kind: 'live_photo',
      url: 'https://blog.example.org/live.jpg',
      motionUrl: 'https://cdn.example.org/live.mp4',
    },
  ],
};

describe.each([
  { name: 'site_spec', specs: [spec] },
  { name: 'generic', specs: [] },
])('media slots with $name extraction', ({ name, specs }) => {
  it('preserves mixed media, captions and final Markdown order through real Defuddle', async () => {
    const result = await clipDocument(mixed, specs);
    assert(result.status === 'ok');
    expect(result.diagnostics).toEqual({
      strategy: name,
      mediaReconciliation: { candidateCount: 4, missing: [] },
    });
    expect(result.media).toMatchObject([
      { id: 'm1', kind: 'image', sourceUrl: 'https://blog.example.org/first.jpg' },
      {
        id: 'm2',
        kind: 'video',
        caption: 'Demo caption',
        posterUrl: 'https://blog.example.org/poster.jpg',
      },
      { id: 'm3', kind: 'live_photo', motionUrl: 'https://cdn.example.org/live.mp4' },
      {
        id: 'm4',
        kind: 'video',
        sourceUrl: 'https://blog.example.org/second.mp4',
        posterUrl: 'https://blog.example.org/cover.jpg',
      },
      { id: 'm5', kind: 'embed', provider: 'youtube' },
      { id: 'm6', kind: 'image', sourceUrl: 'https://blog.example.org/last.jpg' },
    ]);
    expect(result.markdown.match(/first\.jpg|last\.jpg|media:\/\/\w+/g)).toEqual([
      'first.jpg',
      'media://m2',
      'media://m3',
      'media://m4',
      'media://m5',
      'last.jpg',
    ]);
  });

  it('identifies two lost occurrences among six even when URLs repeat', async () => {
    const html = page(
      [1, 2, 3, 4, 5, 6]
        .map((i) => `<video title="Part ${i}" src="/same.mp4" controls></video>`)
        .join(''),
    );
    const standardizer: StandardizerEngine = {
      standardize(doc, options) {
        doc
          .querySelectorAll('[data-clipopo-slot="s2"], [data-clipopo-slot="s5"]')
          .forEach((node) => node.remove());
        return defaultStandardizer.standardize(doc, options);
      },
      toMarkdown: (body, base) => defaultStandardizer.toMarkdown(body, base),
    };
    const result = await clipDocument({ url, html }, specs, { standardizer });
    assert(result.status === 'ok');
    expect(result.diagnostics?.mediaReconciliation).toEqual({
      candidateCount: 6,
      missing: [2, 5].map((i) => ({
        slotId: `s${i}`,
        kind: 'video',
        sourceUrl: 'https://blog.example.org/same.mp4',
        title: `Part ${i}`,
      })),
    });
    expect(result.media.map((m) => m.title)).toEqual(['Part 1', 'Part 3', 'Part 4', 'Part 6']);
    expect(result.markdown.match(/media:\/\/\w+/g)).toEqual([
      'media://m1',
      'media://m2',
      'media://m3',
      'media://m4',
    ]);
  });
});

it('rebuilds slots from the original DOM when site extraction fails', async () => {
  const result = await clipDocument(mixed, [spec], {
    standardizer: {
      standardize(doc, options) {
        if (options.strictContentSelector) {
          doc.querySelector('article')?.replaceChildren();
          return Promise.resolve(null);
        }
        return defaultStandardizer.standardize(doc, options);
      },
      toMarkdown: (body, base) => defaultStandardizer.toMarkdown(body, base),
    },
  });
  assert(result.status === 'ok');
  expect(result.diagnostics).toEqual({
    strategy: 'generic',
    fallbackFrom: 'demo',
    mediaReconciliation: { candidateCount: 4, missing: [] },
  });
  expect(result.media).toHaveLength(6);
});

it('reports every missing slot if no usable content survives', async () => {
  const result = await clipDocument({ url, html: page('<video src="/a.mp4"></video>') }, [], {
    standardizer: {
      standardize: () => Promise.resolve(null),
      toMarkdown: () => Promise.resolve(''),
    },
  });
  assert(result.status === 'no_rule');
  expect(result.diagnostics?.mediaReconciliation).toMatchObject({
    candidateCount: 1,
    missing: [{ slotId: 's1', kind: 'video', sourceUrl: 'https://blog.example.org/a.mp4' }],
  });
});

it('only accepts slots created for this DOM and ignores untrusted iframe provider labels', async () => {
  const result = await clipDocument(
    {
      url,
      html: page(`
    <figure data-clipopo-slot="s1"><img src="media://s1" alt="Fake"></figure>
    <img src="media://unrelated" alt="Spoof">
    <iframe src="https://youtube.com.attacker.example/embed/no" data-clipopo-media-provider="youtube"></iframe>
    <img src="/cover.jpg" alt="Cover" />
    <div data-video-src="/real.mp4" data-poster="/poster.png">
      <video title="A detailed demonstration" src="blob:temporary" controls></video>
    </div>
    <video autoplay muted loop src="/loop.mp4"></video>
    <lite-youtube videoid="abc"></lite-youtube>
    <wistia-player media-id="xyz"></wistia-player>
  `),
    },
    [],
  );
  assert(result.status === 'ok');
  expect(result.media).toMatchObject([
    { id: 'm1', kind: 'image' },
    {
      id: 'm2',
      kind: 'video',
      sourceUrl: 'https://blog.example.org/real.mp4',
      posterUrl: 'https://blog.example.org/poster.png',
    },
    { id: 'm3', kind: 'video', role: 'decorative' },
    { id: 'm4', kind: 'embed', sourceUrl: 'https://www.youtube.com/embed/abc' },
    { id: 'm5', kind: 'embed', sourceUrl: 'https://fast.wistia.net/embed/iframe/xyz' },
  ]);
  expect(result.diagnostics?.mediaReconciliation).toEqual({ candidateCount: 3, missing: [] });
  expect(result.markdown).not.toMatch(/Fake|Spoof|attacker|media:\/\/s/);
  expect(result.markdown.match(/A detailed demonstration/g)).toHaveLength(1);
});

it('keeps an outer player with an ad iframe and counts an allowed nested player only once', async () => {
  const html = page(`
    <div data-video-src="/trailer.mp4"><iframe src="https://ads.example.com/frame"></iframe></div>
    <div data-video-src="/redundant.mp4"><iframe src="https://player.vimeo.com/video/42"></iframe></div>
  `);
  const result = await clipDocument({ url, html }, []);
  assert(result.status === 'ok');
  expect(result.diagnostics?.mediaReconciliation).toEqual({ candidateCount: 2, missing: [] });
  expect(result.media).toMatchObject([
    { id: 'm1', kind: 'video', sourceUrl: 'https://blog.example.org/trailer.mp4' },
    { id: 'm2', kind: 'embed', sourceUrl: 'https://player.vimeo.com/video/42' },
  ]);
});

it('keeps source cards in place without guessing which player owns an unmatched video hint', async () => {
  const result = await clipDocument(
    {
      url,
      html: page(
        '<video poster="/poster.jpg" src="blob:temp"></video><video src="blob:temp2"></video>',
      ),
      mediaHints: [{ kind: 'video', url: 'https://cdn.example.org/unknown.mp4' }],
    },
    [],
  );
  assert(result.status === 'ok');
  expect(result.media).toMatchObject([
    {
      id: 'm1',
      sourceUrl: url,
      posterUrl: 'https://blog.example.org/poster.jpg',
      archiveState: 'failed',
    },
    { id: 'm2', sourceUrl: url, archiveState: 'failed' },
  ]);
  expect(result.markdown.match(/media:\/\/m\d+/g)).toEqual(['media://m1', 'media://m2']);
});

it('reports lost Live Photos and embeds while ignoring lost decoration and removed site noise', async () => {
  const html = mixed.html.replace(
    '<article>',
    '<article><div class="ad"><video src="/ad.mp4"></video></div><video autoplay muted loop src="/animation.mp4"></video>',
  );
  const result = await clipDocument(
    { ...mixed, html },
    [{ ...spec, clean: { contentSelector: 'article', removeSelectors: ['.ad'] } }],
    {
      standardizer: {
        standardize(doc, options) {
          doc
            .querySelectorAll(
              '[data-clipopo-slot="d1"], [data-clipopo-slot="s2"], [data-clipopo-slot="s4"]',
            )
            .forEach((node) => node.remove());
          return defaultStandardizer.standardize(doc, options);
        },
        toMarkdown: (body, base) => defaultStandardizer.toMarkdown(body, base),
      },
    },
  );
  assert(result.status === 'ok');
  expect(result.diagnostics?.mediaReconciliation).toEqual({
    candidateCount: 4,
    missing: [
      {
        slotId: 's2',
        kind: 'live_photo',
        title: 'Motion',
        sourceUrl: 'https://blog.example.org/live.jpg',
      },
      {
        slotId: 's4',
        kind: 'embed',
        title: 'YouTube',
        sourceUrl: 'https://www.youtube.com/embed/123',
      },
    ],
  });
  expect(result.media.map((m) => m.kind)).toEqual(['image', 'video', 'video', 'image']);
});

it.each([
  { path: 'discovery/item', provider: undefined },
  { path: 'explore', provider: 'xiaohongshu' },
])(
  'keeps the RedNote $path body and one video from its capture hint',
  async ({ path, provider }) => {
    const sourceUrl = 'https://cdn.example.org/clip.mp4';
    const result = await clipDocument({
      url: 'https://www.rednote.com/' + path + '/123abc?type=video',
      html: `<div id="noteContainer">
        <div class="media-container"><div class="xgplayer"><video muted></video></div></div>
        <div id="detail-title">采集测试</div>
        <div id="detail-desc"><span class="note-text">短片拍摄过程</span></div>
        <div class="comments-el"><p>评论区内容</p><img src="/avatar.jpg"></div>
      </div>`,
      mediaHints: [{ kind: 'video', url: sourceUrl, provider }],
    });
    assert(result.status === 'ok');
    expect(result.rule).toBe('xiaohongshu');
    expect(result.doc.title).toBe('采集测试');
    expect(result.markdown).toContain('短片拍摄过程');
    expect(result.markdown).not.toContain('评论区内容');
    expect(result.markdown.match(/media:\/\/m\d+/g)).toEqual(['media://m1']);
    expect(result.media).toMatchObject([{ id: 'm1', kind: 'video', sourceUrl }]);
    expect(result.diagnostics?.mediaReconciliation).toEqual({ candidateCount: 1, missing: [] });
  },
);

it.each(['www.xiaohongshu.com', 'www.rednote.com'])('keeps %s gallery order', async (host) => {
  const result = await clipDocument({
    url: 'https://' + host + '/explore/123abc',
    html: '<html><body><div id="noteContainer"><div class="swiper"><video src="/duplicate.mp4"></video></div><p>图文混排</p></div></body></html>',
    mediaHints: [
      { kind: 'image', provider: 'xiaohongshu', url: 'https://cdn.example.org/a.jpg' },
      {
        kind: 'live_photo',
        provider: 'xiaohongshu',
        url: 'https://cdn.example.org/b.jpg',
        motionUrl: 'https://cdn.example.org/b.mp4',
      },
      { kind: 'image', provider: 'xiaohongshu', url: 'https://cdn.example.org/c.jpg' },
      {
        kind: 'live_photo',
        provider: 'xiaohongshu',
        url: 'https://cdn.example.org/d.jpg',
        motionUrl: 'https://cdn.example.org/d.mp4',
      },
    ],
  });
  assert(result.status === 'ok');
  expect(result.diagnostics).toEqual({
    strategy: 'site_adapter',
    mediaReconciliation: { candidateCount: 2, missing: [] },
  });
  expect(result.media).toMatchObject([
    { kind: 'image', id: 'm1' },
    { kind: 'live_photo', id: 'm2', motionUrl: 'https://cdn.example.org/b.mp4' },
    { kind: 'image', id: 'm3' },
    { kind: 'live_photo', id: 'm4', motionUrl: 'https://cdn.example.org/d.mp4' },
  ]);
  expect(result.markdown).toContain('图文混排');
  expect(result.markdown.match(/[ac]\.jpg|media:\/\/m\d+/g)).toEqual([
    'a.jpg',
    'media://m2',
    'c.jpg',
    'media://m4',
  ]);
});
