// @vitest-environment jsdom
import { act } from 'react';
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
    syncPolicy: 'inherit',
    syncStatus: 'synced',
    baseVersion: 3,
    conflictOf: null,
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
  it('places the title before the lightweight metadata row in both read and edit modes', () => {
    const doc = makeDoc();
    act(() =>
      root.render(
        <DocumentCanvas
          doc={doc}
          settings={null}
          wideMode={false}
          editMode={false}
          onAutoSave={vi.fn(() => Promise.resolve(true))}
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
          onAutoSave={vi.fn(() => Promise.resolve(true))}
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
            defaultSyncPolicy: 'cloud_sync',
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
    expect(host.textContent).toContain('https://example.com/map-design');
    expect(host.textContent).toContain('v3');
    expect(host.textContent).toContain('已开启');
    expect(host.textContent).toContain('附件清单（1 份）');
    expect(host.querySelector('button[aria-current="location"]')?.textContent).toBe('第一节');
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
