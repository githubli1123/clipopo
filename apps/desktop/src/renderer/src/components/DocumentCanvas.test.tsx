import type { MediaAsset } from '@clipopo/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DesktopDocDto } from '../../../shared/ipc.js';
import { DocumentCanvas } from './DocumentCanvas.js';
import { MarkdownMedia } from './MarkdownMedia.js';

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
    syncStatus: 'synced',
    syncSeq: 1,
    baseVersion: 0,
    createdAt: '2026-12-14T00:00:00.000Z',
    updatedAt: '2026-12-14T00:00:00.000Z',
    deletedAt: null,
  };
}

describe('MarkdownMedia & DocumentCanvas', () => {
  it('renders blob:// images as clipopo-blob://blob/<hash>, sets no-referrer on external images, and strips unsafe schemes', () => {
    const hash = 'a'.repeat(64);
    const emptyMedia = new Map<string, MediaAsset>();
    const html = renderToStaticMarkup(
      <div>
        <MarkdownMedia src={`blob://${hash}`} alt="local" mediaById={emptyMedia} />
        <MarkdownMedia src="https://pic.example.com/a.png" alt="ext" mediaById={emptyMedia} />
        <MarkdownMedia src="javascript:alert(1)" alt="bad" mediaById={emptyMedia} />
      </div>,
    );

    expect(html).toContain(`<img src="clipopo-blob://blob/${hash}" alt="local" loading="lazy"/>`);
    expect(html).toContain(
      '<img src="https://pic.example.com/a.png" alt="ext" loading="lazy" referrerPolicy="no-referrer"/>',
    );
    expect(html).not.toContain('javascript:');
  });

  it('renders media:// placeholders via mediaManifest (local video, remote video with poster, bilibili embed)', () => {
    const vHash = 'c'.repeat(64);
    const pHash = 'd'.repeat(64);
    const mediaById = new Map<string, MediaAsset>([
      [
        'm1',
        {
          id: 'm1',
          kind: 'video',
          sourceUrl: 'https://cdn.example.com/local.mp4',
          blobHash: vHash,
          posterBlobHash: pHash,
          status: 'local',
        },
      ],
      [
        'm2',
        {
          id: 'm2',
          kind: 'video',
          sourceUrl: 'https://cdn.example.com/remote.mp4',
          posterUrl: 'https://cdn.example.com/poster.jpg',
          posterBlobHash: pHash,
          blobHash: null,
          status: 'remote_only',
        },
      ],
      [
        'm3',
        {
          id: 'm3',
          kind: 'embed',
          provider: 'bilibili',
          sourceUrl: 'https://player.bilibili.com/player.html?bvid=BV1xx',
          title: 'B站演示',
          status: 'remote_only',
        },
      ],
    ]);

    const html = renderToStaticMarkup(
      <div>
        <MarkdownMedia src="media://m1" alt="Local" mediaById={mediaById} />
        <MarkdownMedia
          src="media://m2"
          alt="Remote"
          mediaById={mediaById}
          onArchiveMedia={() => undefined}
        />
        <MarkdownMedia src="media://m3" alt="Bili" mediaById={mediaById} />
      </div>,
    );

    expect(html).toContain(
      `<video class="prose-media-video" controls="" preload="none" src="clipopo-blob://blob/${vHash}" poster="clipopo-blob://blob/${pHash}">`,
    );
    expect(html).toContain(
      `<img class="prose-media-poster" src="clipopo-blob://blob/${pHash}" alt="Remote" loading="lazy"/>`,
    );
    expect(html).toContain('离线保存原片');
    expect(html).toContain('https://cdn.example.com/remote.mp4');
    expect(html).toContain('Bilibili');
    expect(html).toContain('https://player.bilibili.com/player.html?bvid=BV1xx');
  });

  it('renders live_photo media:// cards with still blob image, Live Photo badge, and motion toggle button', () => {
    const photoHash = 'e'.repeat(64);
    const motionHash = 'f'.repeat(64);
    const mediaById = new Map<string, MediaAsset>([
      [
        'm1',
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
      ],
    ]);

    const html = renderToStaticMarkup(
      <MarkdownMedia src="media://m1" alt="实况图 1" mediaById={mediaById} />,
    );

    expect(html).toContain(
      `<img src="clipopo-blob://blob/${photoHash}" alt="实况图 1" loading="lazy"/>`,
    );
    expect(html).toContain('Live Photo');
    expect(html).toContain('播放实况');
  });

  it('renders live_photo without motion source as still card without play button', () => {
    const photoHash = 'e'.repeat(64);
    const mediaById = new Map<string, MediaAsset>([
      [
        'm1',
        {
          id: 'm1',
          kind: 'live_photo',
          sourceUrl: 'https://sns-webpic-qc.xhscdn.com/photo-1.jpg',
          alt: '静态实况图',
          blobHash: photoHash,
          posterBlobHash: photoHash,
          motionBlobHash: null,
          provider: 'xiaohongshu',
          status: 'local',
        },
      ],
    ]);

    const html = renderToStaticMarkup(
      <MarkdownMedia src="media://m1" alt="静态实况图" mediaById={mediaById} />,
    );

    expect(html).toContain(
      `<img src="clipopo-blob://blob/${photoHash}" alt="静态实况图" loading="lazy"/>`,
    );
    expect(html).toContain('Live Photo');
    expect(html).not.toContain('播放实况');
  });

  it('renders DocumentCanvas in empty, read, and edit modes cleanly in SSR', () => {
    const emptyHtml = renderToStaticMarkup(
      <DocumentCanvas
        doc={null}
        settings={null}
        wideMode={false}
        editMode={false}
        onAutoSave={vi.fn()}
        onExitEdit={vi.fn()}
        onUpdateTags={vi.fn()}
        onOpenCapture={vi.fn()}
      />,
    );
    expect(emptyHtml).toContain('还没有剪藏或笔记');

    const readHtml = renderToStaticMarkup(
      <DocumentCanvas
        doc={createDoc('# Hello\n\nBody text')}
        settings={null}
        wideMode={false}
        editMode={false}
        onAutoSave={vi.fn()}
        onExitEdit={vi.fn()}
        onUpdateTags={vi.fn()}
        onOpenCapture={vi.fn()}
      />,
    );
    expect(readHtml).toContain('Test Document');
    expect(readHtml).toContain('文档目录');

    const editHtml = renderToStaticMarkup(
      <DocumentCanvas
        doc={createDoc('# Hello\n\nBody text')}
        settings={null}
        wideMode={true}
        editMode={true}
        onAutoSave={vi.fn()}
        onExitEdit={vi.fn()}
        onUpdateTags={vi.fn()}
        onOpenCapture={vi.fn()}
      />,
    );
    expect(editHtml).toContain('源码视图');
    expect(editHtml).toContain('完成编辑');
  });

  it('renders #t=<sec> timestamp links as interactive seek anchors and shows archive/release buttons when callbacks are provided', () => {
    const vHash = 'c'.repeat(64);
    const pHash = 'd'.repeat(64);
    const mediaById = new Map<string, MediaAsset>([
      [
        'm1',
        {
          id: 'm1',
          kind: 'video',
          sourceUrl: 'https://www.youtube.com/watch?v=abc',
          blobHash: vHash,
          posterBlobHash: pHash,
          status: 'local',
          archiveState: 'archived',
        },
      ],
      [
        'm2',
        {
          id: 'm2',
          kind: 'embed',
          provider: 'bilibili',
          sourceUrl: 'https://www.bilibili.com/video/BV1xx411c7mD',
          title: 'B站待确认',
          blobHash: null,
          status: 'remote_only',
          archiveState: 'needs_confirm',
        },
      ],
    ]);

    const mediaHtml = renderToStaticMarkup(
      <div>
        <MarkdownMedia
          src="media://m1"
          alt="Local"
          mediaById={mediaById}
          onReleaseMedia={vi.fn()}
        />
        <MarkdownMedia
          src="media://m2"
          alt="Bili"
          mediaById={mediaById}
          onArchiveMedia={vi.fn()}
          onAttachLocalMedia={vi.fn()}
        />
      </div>,
    );
    const archived = new Map(mediaById);
    archived.set('m2', {
      ...mediaById.get('m2')!,
      status: 'local',
      archiveState: 'archived',
      blobHash: vHash,
      mimeType: 'video/mp4',
    });
    const player = renderToStaticMarkup(
      <MarkdownMedia src="media://m2" alt="Bili" mediaById={archived} />,
    );
    expect(player).toContain('<video');
    expect(player).toContain('clipopo-blob://blob/' + vHash);
    expect(mediaHtml).toContain('管理原片');
    expect(mediaHtml).toContain('待确认归档');
    expect(mediaHtml).toContain('离线保存原片');
    expect(mediaHtml).toContain('关联本地视频');

    const docHtml = renderToStaticMarkup(
      <DocumentCanvas
        doc={createDoc('Jump to [01:23](#t=83) for details')}
        settings={null}
        wideMode={false}
        editMode={false}
        onAutoSave={vi.fn()}
        onExitEdit={vi.fn()}
        onUpdateTags={vi.fn()}
        onOpenCapture={vi.fn()}
      />,
    );
    expect(docHtml).toContain('class="prose-timestamp-link"');
    expect(docHtml).toContain('href="#t=83"');
    expect(docHtml).not.toContain('href="#t=83" target="_blank"');
  });

  it('renders native collapsible <details> blocks with interactive timestamps without cluttering healthy video_note reading view', () => {
    const videoDoc: DesktopDocDto = {
      ...createDoc(
        '## 一句话核心摘要\n\n测试摘要\n\n<details>\n<summary>原始字幕与时间轴（共 2 段）</summary>\n\n[01:23](#t=83) Hello world\n\n</details>',
      ),
      kind: 'video_note',
    };
    const html = renderToStaticMarkup(
      <DocumentCanvas
        doc={videoDoc}
        settings={null}
        wideMode={false}
        editMode={false}
        onAutoSave={vi.fn()}
        onExitEdit={vi.fn()}
        onUpdateTags={vi.fn()}
        onOpenCapture={vi.fn()}
        onOpenReparse={vi.fn()}
      />,
    );

    expect(html).toContain('<details class="prose-details">');
    expect(html).toContain(
      '<summary class="prose-details-summary">原始字幕与时间轴（共 2 段）</summary>',
    );
    expect(html).toContain('class="prose-timestamp-link"');
    expect(html).not.toContain('prose-raw-markdown-body');
    expect(html).not.toContain('重新生成并另存为副本');
  });
});
