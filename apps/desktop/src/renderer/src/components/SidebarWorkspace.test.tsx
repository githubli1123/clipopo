// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopDocSummaryDto } from '../../../shared/ipc.js';
import { QuickSearchModal } from './QuickSearchModal.js';
import { Sidebar } from './Sidebar.js';

let host: HTMLDivElement;
let root: Root;

function makeDoc(
  overrides: Partial<DesktopDocSummaryDto> & { id: string; title: string },
): DesktopDocSummaryDto {
  return {
    kind: 'note',
    tags: [],
    sourceUrl: null,
    author: null,
    publishedAt: null,
    clipRule: null,
    wordCount: 120,
    assetHashes: [],
    syncPolicy: 'inherit',
    syncStatus: 'synced',
    baseVersion: 1,
    conflictOf: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    deletedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  HTMLElement.prototype.showPopover = vi.fn();
  HTMLElement.prototype.hidePopover = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Sidebar workspace', () => {
  it('groups docs by time, shows accurate category counts, and keeps active doc isolated when acting on another row', () => {
    const now = new Date();
    const yesterday = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - 1,
      12,
      0,
      0,
    ).toISOString();
    const docs: DesktopDocSummaryDto[] = [
      makeDoc({ id: 'a', title: '山径地图', kind: 'note', updatedAt: now.toISOString() }),
      makeDoc({
        id: 'b',
        title: '网页剪藏文章',
        kind: 'article_clip',
        sourceUrl: 'https://example.com/post',
        updatedAt: yesterday,
      }),
      makeDoc({ id: 'c', title: '视频笔记示例', kind: 'video_note', updatedAt: now.toISOString() }),
    ];

    const onSelectDoc = vi.fn();
    const onDeleteDoc = vi.fn();
    const onFilterChange = vi.fn();

    act(() =>
      root.render(
        <Sidebar
          docs={docs}
          clipTasks={[]}
          videoJobs={[]}
          activeDocId="a"
          activeTaskId={null}
          activeVideoJobId={null}
          filterKind="all"
          authState={null}
          syncStatus={null}
          settings={null}
          syncing={false}
          onSelectDoc={onSelectDoc}
          onDeleteDoc={onDeleteDoc}
          onCopyText={vi.fn()}
          onSelectTask={vi.fn()}
          onSelectVideoJob={vi.fn()}
          onCancelVideoJob={vi.fn()}
          onRetryVideoJob={vi.fn()}
          onDismissVideoJob={vi.fn()}
          onFilterChange={onFilterChange}
          onOpenCapture={vi.fn()}
          onOpenSettings={vi.fn()}
          onSyncNow={vi.fn()}
        />,
      ),
    );

    const catNav = host.querySelector('nav[aria-label="文档分类"]');
    expect(catNav?.textContent).toContain('全部文档3');
    expect(catNav?.textContent).toContain('网页剪藏1');
    expect(catNav?.textContent).toContain('笔记1');
    expect(catNav?.textContent).toContain('视频笔记1');

    expect(host.textContent).toContain('今天');
    expect(host.textContent).toContain('昨天');
    expect(host.textContent).toContain('仅本地');

    // Open menu on row B and delete confirm — active doc A must not be switched.
    const menuTriggerB = host.querySelector<HTMLButtonElement>(
      'button[aria-label="「网页剪藏文章」更多操作"]',
    );
    expect(menuTriggerB).not.toBeNull();
    act(() => menuTriggerB?.click());
    const dangerItem = host.querySelector<HTMLButtonElement>('button[data-danger="true"]');
    act(() => dangerItem?.click());
    expect(onSelectDoc).not.toHaveBeenCalled();

    const dialog = host.querySelector('dialog');
    expect(dialog?.textContent).toContain('网页剪藏文章');
    const confirmBtn = dialog?.querySelector<HTMLButtonElement>('button[data-variant="danger"]');
    act(() => confirmBtn?.click());
    expect(onDeleteDoc).toHaveBeenCalledWith('b');
    expect(onSelectDoc).not.toHaveBeenCalled();
  });

  it('supports keyboard selection and empty-state reset in QuickSearchModal', () => {
    const docs = [
      makeDoc({ id: 'one', title: 'Alpha 指南' }),
      makeDoc({ id: 'two', title: 'Beta 纪要', tags: ['设计'] }),
    ];
    const onSelectDoc = vi.fn();
    const onClose = vi.fn();

    act(() =>
      root.render(<QuickSearchModal docs={docs} onClose={onClose} onSelectDoc={onSelectDoc} />),
    );

    const input = host.querySelector<HTMLInputElement>('input');
    expect(document.activeElement).toBe(input);

    // Move highlight to second item and press Enter.
    act(() => {
      input?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      );
    });
    act(() => {
      input?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    });
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSelectDoc).toHaveBeenCalledWith('two');

    // Filter to non-matching query and verify clear search button resets.
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        input,
        '不存在的关键词',
      );
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.textContent).toContain('没有找到相关内容');
    const clearBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent === '清除搜索',
    );
    act(() => clearBtn?.click());
    expect(input?.value).toBe('');
    expect(host.querySelectorAll('[role="option"]').length).toBe(2);
  });
});
