import type { MediaAsset } from '@clipopo/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DesktopDocDto } from '../../../shared/ipc.js';
import { DocumentCanvas } from './DocumentCanvas.js';

function createDoc(contentMd: string, mediaManifest?: MediaAsset[]): DesktopDocDto {
  return {
    id: 'doc-1',
    kind: 'article_clip',
    title: 'Test Document',
    contentMd,
    tags: [],
    sourceUrl: 'https://example.com/article',
    author: 'Tester',
    publishedAt: null,
    clipRule: 'generic',
    wordCount: 42,
    assetHashes: [],
    mediaManifest,
    syncPolicy: 'inherit',
    syncStatus: 'local',
    baseVersion: 0,
    conflictOf: null,
    createdAt: '2026-12-14T00:00:00.000Z',
    updatedAt: '2026-12-14T00:00:00.000Z',
    deletedAt: null,
  };
}

describe('DocumentCanvas', () => {
  it('renders blob:// images as clipopo-blob://blob/<hash>, sets no-referrer on external images, and strips unsafe schemes', () => {
    const hash = 'a'.repeat(64);
    const md = [
      `![local](blob://${hash})`,
      '',
      '![ext](https://pic.example.com/a.png)',
      '',
      '![bad](javascript:alert(1))',
      '',
      '[safe](https://example.com) and [xss](javascript:alert(1))',
    ].join('\n');

    const html = renderToStaticMarkup(
      <DocumentCanvas
        doc={createDoc(md)}
        settings={null}
        wideMode={false}
        editMode={false}
        onSaveEdit={vi.fn()}
        onCancelEdit={vi.fn()}
        onUpdateTags={vi.fn()}
        onOpenCapture={vi.fn()}
      />,
    );

    expect(html).toContain(`<img src="clipopo-blob://blob/${hash}" alt="local" loading="lazy"/>`);
    expect(html).toContain(
      '<img src="https://pic.example.com/a.png" alt="ext" loading="lazy" referrerPolicy="no-referrer"/>',
    );
    expect(html).toContain('<a href="https://example.com">safe</a>');
    expect(html).not.toContain('javascript:');
  });

  it('renders media:// placeholders via mediaManifest (local video, remote video with poster, bilibili embed)', () => {
    const vHash = 'c'.repeat(64);
    const pHash = 'd'.repeat(64);
    const md = [
      '![Local](media://m1)',
      '',
      '![Remote](media://m2)',
      '',
      '![Bili](media://m3)',
    ].join('\n');
    const manifest: MediaAsset[] = [
      {
        id: 'm1',
        kind: 'video',
        sourceUrl: 'https://cdn.example.com/local.mp4',
        blobHash: vHash,
        posterBlobHash: pHash,
        status: 'local',
      },
      {
        id: 'm2',
        kind: 'video',
        sourceUrl: 'https://cdn.example.com/remote.mp4',
        posterUrl: 'https://cdn.example.com/poster.jpg',
        posterBlobHash: pHash,
        blobHash: null,
        status: 'remote_only',
      },
      {
        id: 'm3',
        kind: 'embed',
        provider: 'bilibili',
        sourceUrl: 'https://player.bilibili.com/player.html?bvid=BV1xx',
        title: 'B站演示',
        status: 'remote_only',
      },
    ];

    const html = renderToStaticMarkup(
      <DocumentCanvas
        doc={createDoc(md, manifest)}
        settings={null}
        wideMode={false}
        editMode={false}
        onSaveEdit={vi.fn()}
        onCancelEdit={vi.fn()}
        onUpdateTags={vi.fn()}
        onOpenCapture={vi.fn()}
      />,
    );

    expect(html).toContain(
      `<video class="prose-media-video" controls="" preload="metadata" src="clipopo-blob://blob/${vHash}" poster="clipopo-blob://blob/${pHash}">`,
    );
    expect(html).toContain(
      `<img class="prose-media-poster" src="clipopo-blob://blob/${pHash}" alt="Remote" loading="lazy"/>`,
    );
    expect(html).toContain('视频资源（离线缓存预留）');
    expect(html).toContain('Bilibili');
    expect(html).toContain('https://player.bilibili.com/player.html?bvid=BV1xx');
  });

  it('renders live_photo media:// cards with still blob image, Live Photo badge, and motion toggle button', () => {
    const photoHash = 'e'.repeat(64);
    const motionHash = 'f'.repeat(64);
    const manifest: MediaAsset[] = [
      {
        id: 'm1',
        kind: 'live_photo',
        sourceUrl: 'https://sns-webpic-qc.xhscdn.com/photo-1.jpg',
        motionUrl: 'https://sns-video-bd.xhscdn.com/motion-1.mp4',
        alt: '实况图 1',
        blobHash: photoHash,
        posterBlobHash: photoHash,
        motionBlobHash: motionHash,
        provider: 'xiaohongshu',
        status: 'local',
      },
    ];

    const html = renderToStaticMarkup(
      <DocumentCanvas
        doc={createDoc('![实况图 1](media://m1)', manifest)}
        settings={null}
        wideMode={false}
        editMode={false}
        onSaveEdit={vi.fn()}
        onCancelEdit={vi.fn()}
        onUpdateTags={vi.fn()}
        onOpenCapture={vi.fn()}
      />,
    );

    expect(html).toContain(
      `<img src="clipopo-blob://blob/${photoHash}" alt="实况图 1" loading="lazy"/>`,
    );
    expect(html).toContain('Live Photo');
    expect(html).toContain('播放实况');
  });
});
