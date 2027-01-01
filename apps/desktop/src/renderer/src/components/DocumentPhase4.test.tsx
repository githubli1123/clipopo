// @vitest-environment jsdom
import { act } from 'react';
import type { MediaAsset } from '@clipopo/shared';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopDocDto } from '../../../shared/ipc.js';
import { DocumentCanvas } from './DocumentCanvas.js';
import { DocumentPropertiesCard } from './DocumentPropertiesCard.js';
import { MiniToc } from './MiniToc.js';
import { ReaderCodeBlock } from './reader/ReaderCodeBlock.js';
import { RightOutlinePanel } from './RightOutlinePanel.js';

let host: HTMLDivElement;
let root: Root;

function makeDoc(overrides?: Partial<DesktopDocDto>): DesktopDocDto {
  return {
    id: 'doc-1',
    kind: 'article_clip',
    title: '山径地图的标注设计',
    contentMd: '## 第一节\n\n正文段落。\n\n### 子章节\n\n更多内容。',
    tags: ['地图'],
    sourceUrl: 'https://example.com/map-design',
    author: '作者甲',
    publishedAt: null,
    clipRule: 'generic',
    wordCount: 900,
    assetHashes: ['a'.repeat(64)],
    syncStatus: 'synced',
    syncSeq: 1,
    baseVersion: 3,
    createdAt: '2026-12-20T08:00:00.000Z',
    updatedAt: '2026-12-27T08:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Phase 4 reading & editing experience', () => {
  function showDoc(
    id: string,
    overrides?: Partial<DesktopDocDto>,
    onError?: (message: string) => void,
  ) {
    act(() =>
      root.render(
        <DocumentCanvas
          key={id}
          doc={makeDoc({ id, ...overrides })}
          onError={onError}
          settings={null}
          wideMode={false}
          editMode={false}
          onAutoSave={vi.fn()}
          onExitEdit={vi.fn()}
          onUpdateTags={vi.fn()}
          onOpenCapture={vi.fn()}
        />,
      ),
    );
    return host.querySelector<HTMLElement>('.canvas-scroll')!;
  }

  const video: MediaAsset = {
    id: 'v1',
    kind: 'video',
    sourceUrl: 'https://www.bilibili.com/video/BV123?p=2',
    status: 'local',
    blobHash: 'b'.repeat(64),
  };
  const timeline = '[01:04](#t=64)\n\n![视频](media://v1)';

  it.each(['video', 'audio'] as const)(
    'seeks the %s instead of an earlier playing Live Photo',
    (kind) => {
      const canvas = showDoc('live-' + kind, {
        contentMd: '![实况](media://photo)\n\n' + timeline,
        mediaManifest: [
          { ...video, id: 'photo', kind: 'live_photo', motionBlobHash: 'c'.repeat(64) },
          { ...video, kind },
        ],
      });
      act(() => canvas.querySelector<HTMLButtonElement>('.prose-media-live-btn')!.click());
      const [motion, player] = canvas.querySelectorAll<HTMLMediaElement>('video, audio');
      const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
      motion!.scrollIntoView = vi.fn();
      const scroll = vi.fn();
      player!.scrollIntoView = scroll;
      act(() => canvas.querySelector<HTMLAnchorElement>('.prose-timestamp-link')!.click());
      expect(motion!.currentTime).toBe(0);
      expect(player!.currentTime).toBe(64);
      expect(scroll).toHaveBeenCalledOnce();
      expect(play.mock.contexts).toEqual([player]);
    },
  );

  it('does not pick the first player when the timeline could also refer to a remote video', () => {
    const onError = vi.fn();
    const canvas = showDoc(
      'ambiguous',
      {
        contentMd: timeline + '\n\n![另一个视频](media://v2)',
        mediaManifest: [video, { ...video, id: 'v2', status: 'remote_only', blobHash: null }],
      },
      onError,
    );
    const player = canvas.querySelector('video')!;
    player.scrollIntoView = vi.fn();
    const play = vi.spyOn(player, 'play').mockResolvedValue();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    act(() => canvas.querySelector<HTMLAnchorElement>('.prose-timestamp-link')!.click());
    expect(play).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('多个'));
  });

  it('opens the single remote video with its original page and the selected time', () => {
    const canvas = showDoc('remote', {
      kind: 'video_note',
      sourceUrl: video.sourceUrl,
      contentMd: '![背景](media://bg)\n\n' + timeline + '\n\n![重复引用](media://v1)',
      mediaManifest: [
        { ...video, id: 'bg', role: 'decorative' },
        { ...video, status: 'remote_only', blobHash: null },
      ],
    });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    act(() => canvas.querySelector<HTMLAnchorElement>('.prose-timestamp-link')!.click());
    expect(open).toHaveBeenCalledWith(video.sourceUrl + '&t=64', '_blank', 'noopener,noreferrer');
  });

  it('restores each document before paint after a keyed remount', () => {
    const first = showDoc('read-a');
    first.scrollTop = 680;
    act(() => {
      first.dispatchEvent(new Event('scroll'));
    });
    const second = showDoc('read-b');
    expect(second.scrollTop).toBe(0);
    second.scrollTop = 220;
    act(() => {
      second.dispatchEvent(new Event('scroll'));
    });
    expect(showDoc('read-a').scrollTop).toBe(680);
    expect(showDoc('read-b').scrollTop).toBe(220);
  });

  it('opens a chapter preview after dwell, follows keyboard focus and restores the trigger', () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return new DOMRect(0, this.id === 'heading-1' ? 400 : 0, 400, 24);
    });
    showDoc('toc-a');
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="文档目录"]')!;
    const panel = () => host.querySelector('[role="navigation"][popover]');
    act(() => {
      trigger.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
      vi.advanceTimersByTime(399);
    });
    expect(panel()).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(panel()?.textContent).toContain('正文段落。');
    const press = (key: string) =>
      act(() => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
        );
      });
    act(() => trigger.focus());
    press('ArrowDown');
    press('ArrowDown');
    expect(document.activeElement?.textContent).toBe('子章节');
    expect(panel()?.textContent).toContain('更多内容。');
    expect(panel()?.textContent).toContain('2 / 2');
    press('Escape');
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('places the title before the lightweight metadata row in both read and edit modes', () => {
    const doc = makeDoc();
    act(() =>
      root.render(
        <DocumentCanvas
          doc={doc}
          settings={null}
          wideMode={false}
          editMode={false}
          onAutoSave={vi.fn()}
          onExitEdit={vi.fn()}
          onUpdateTags={vi.fn()}
          onOpenCapture={vi.fn()}
        />,
      ),
    );
    const readTitle = host.querySelector('h1');
    const readTags = host.querySelector('[aria-label="文档标签"]');
    expect(readTitle?.textContent).toBe('山径地图的标注设计');
    expect(readTags).not.toBeNull();
    expect(
      readTitle && readTags
        ? Boolean(readTitle.compareDocumentPosition(readTags) & Node.DOCUMENT_POSITION_FOLLOWING)
        : false,
    ).toBe(true);

    act(() =>
      root.render(
        <DocumentCanvas
          doc={doc}
          settings={null}
          wideMode={false}
          editMode={true}
          onAutoSave={vi.fn()}
          onExitEdit={vi.fn()}
          onUpdateTags={vi.fn()}
          onOpenCapture={vi.fn()}
        />,
      ),
    );
    const editTitle = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="文档标题"]');
    const editTags = host.querySelector('[aria-label="文档标签"]');
    expect(editTitle?.value).toBe('山径地图的标注设计');
    expect(
      editTitle && editTags
        ? Boolean(editTitle.compareDocumentPosition(editTags) & Node.DOCUMENT_POSITION_FOLLOWING)
        : false,
    ).toBe(true);
  });

  it('guards IME composition when adding tags and displays full properties in RightOutlinePanel', () => {
    const onUpdateTags = vi.fn();
    const doc = makeDoc();
    act(() =>
      root.render(<DocumentPropertiesCard doc={doc} settings={null} onUpdateTags={onUpdateTags} />),
    );

    const addBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('标签'),
    );
    act(() => addBtn?.click());
    const input = host.querySelector<HTMLInputElement>('input[aria-label="新标签名称"]');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        input,
        '新标签',
      );
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // Composing Enter must not commit.
    act(() => {
      input?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
          isComposing: true,
        }),
      );
    });
    expect(onUpdateTags).not.toHaveBeenCalled();

    act(() => {
      input?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    });
    expect(onUpdateTags).toHaveBeenCalledWith(['地图', '新标签']);

    const onCopyText = vi.fn();
    act(() =>
      root.render(
        <RightOutlinePanel
          doc={doc}
          settings={{
            mirrorEnabled: true,
            mirrorTargetDir: '/tmp/mirror',
            serverUrl: 'https://api.example.com',
            instanceName: null,
          }}
          activeHeadingId="heading-0"
          onCopyText={onCopyText}
          onClose={vi.fn()}
        />,
      ),
    );
    const source = host.querySelector('a[href="https://example.com/map-design"]');
    expect(source?.textContent?.trim()).toBe('example.com');
    expect(source?.getAttribute('title')).toBe('https://example.com/map-design');
    const active = host.querySelector('button[aria-current="location"]');
    expect(active?.textContent).toBe('第一节');
    expect(active?.getAttribute('data-depth')).toBe('0');
    expect(host.querySelector('button[data-depth="1"]')?.textContent).toBe('子章节');
    const triggers = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]'));
    expect(triggers.map((el) => el.getAttribute('aria-expanded'))).toEqual([
      'true',
      'true',
      'false',
      'false',
    ]);
    const storage = triggers.find((el) => el.textContent === '存储与版本');
    const assets = triggers.find((el) => el.textContent === '附件清单1 份');
    expect(host.textContent).not.toContain('已开启');
    act(() => storage?.click());
    expect(host.textContent).toContain('v3');
    expect(host.textContent).toContain('已开启');
    act(() => assets?.click());
    expect(storage?.getAttribute('aria-expanded')).toBe('true');
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="复制附件地址"]')?.click());
    expect(onCopyText).toHaveBeenCalledWith(`blob://${doc.assetHashes[0]}`, '附件地址');
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="复制来源地址"]')?.click());
    expect(onCopyText).toHaveBeenCalledWith(doc.sourceUrl, '来源地址');
  });

  it('skips an empty outline and keeps the close and reparse controls independent of the disclosure', () => {
    const close = vi.fn();
    const reparse = vi.fn();
    const doc = makeDoc({ contentMd: '无标题正文', assetHashes: [] });
    act(() =>
      root.render(<RightOutlinePanel doc={doc} overlay onClose={close} onOpenReparse={reparse} />),
    );
    const panel = host.querySelector('aside[data-overlay="true"]');
    expect(panel?.textContent).not.toContain('章节目录');
    expect(panel?.textContent).not.toContain('附件清单');
    expect(panel?.querySelector('[role="alert"]')?.textContent).toBeUndefined();
    act(() => panel?.querySelector<HTMLButtonElement>('[aria-label="重新解析..."]')?.click());
    expect(reparse).toHaveBeenCalledOnce();
    expect(panel?.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    act(() => panel?.querySelector<HTMLButtonElement>('[aria-label="关闭面板"]')?.click());
    expect(close).toHaveBeenCalledOnce();
    act(() => {
      panel?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('exposes a single keyboard trigger for MiniToc and selects headings', () => {
    const onSelect = vi.fn();
    act(() =>
      root.render(
        <MiniToc
          headings={[
            { id: 'h-1', level: 2, text: '第一章' },
            { id: 'h-2', level: 3, text: '第二节' },
          ]}
          activeHeadingId="h-2"
          onSelectHeading={onSelect}
        />,
      ),
    );

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="文档目录"]');
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    act(() => trigger?.click());
    expect(trigger?.getAttribute('aria-expanded')).toBe('true');
    expect(host.textContent).toContain('2 / 2');

    const item = host.querySelector<HTMLButtonElement>('button[data-toc-item]');
    act(() => item?.click());
    expect(onSelect).toHaveBeenCalledWith('h-1');
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
  });

  it('announces code copy feedback for 1200ms in ReaderCodeBlock', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    act(() => root.render(<ReaderCodeBlock language="ts" code="const x = 1;" />));
    const copyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="复制代码"]');
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith('const x = 1;');
    expect(host.querySelector('[role="status"]')?.textContent).toBe('已复制代码');
    expect(copyBtn?.textContent).toContain('已复制');

    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(copyBtn?.textContent).toContain('复制');
    expect(host.querySelector('[role="status"]')?.textContent).toBe('');
  });
});
