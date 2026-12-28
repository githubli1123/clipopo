// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopDocSummaryDto } from '../../../shared/ipc.js';
import { formatDocFullTime } from '../utils/doc-time.js';
import { QuickSearchModal } from './QuickSearchModal.js';
import { SidebarDocRow } from './SidebarDocRow.js';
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Sidebar workspace', () => {
  it('keeps an error visible with a single retry action even without pending uploads', () => {
    const retry = vi.fn();
    const render = (state: 'idle' | 'syncing' | 'error') =>
      act(() =>
        root.render(
          <Sidebar
            docs={[]}
            clipTasks={[]}
            videoJobs={[]}
            activeDocId={null}
            activeTaskId={null}
            activeVideoJobId={null}
            filterKind="all"
            settings={null}
            syncing={false}
            authState={{
              authenticated: true,
              serverUrl: 'https://example.com',
              user: null,
              device: null,
            }}
            syncStatus={{
              state,
              pendingCount: 0,
              lastSyncedAt: '2026-12-20T01:00:00Z',
              lastError: state === 'error' ? '网络异常' : null,
            }}
            onSyncNow={retry}
            onSelectDoc={vi.fn()}
            onSelectTask={vi.fn()}
            onSelectVideoJob={vi.fn()}
            onCancelVideoJob={vi.fn()}
            onRetryVideoJob={vi.fn()}
            onDismissVideoJob={vi.fn()}
            onFilterChange={vi.fn()}
            onOpenCapture={vi.fn()}
            onOpenSettings={vi.fn()}
          />,
        ),
      );
    render('error');
    expect(host.textContent).toContain('同步失败');
    expect(host.textContent).not.toContain('已同步');
    act(() => host.querySelector<HTMLButtonElement>('[title="网络异常"]')?.click());
    expect(retry).toHaveBeenCalledOnce();
    render('syncing');
    expect(host.textContent).toContain('同步中');
    expect(host.textContent).not.toContain('同步失败');
    render('idle');
    expect(host.textContent).toContain('已同步');
  });

  it('filters immediately while full text search is pending, including for Enter', () => {
    vi.useFakeTimers();
    const docs = [makeDoc({ id: 'a', title: 'Alpha' }), makeDoc({ id: 'b', title: 'Beta' })];
    const listDocs = vi.fn();
    vi.stubGlobal('clipopoBridge', { listDocs });
    const onSelectDoc = vi.fn();
    act(() =>
      root.render(<QuickSearchModal docs={docs} onSelectDoc={onSelectDoc} onClose={vi.fn()} />),
    );
    const input = host.querySelector('input')!;
    function typeAndEnter(value: string) {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          input,
          value,
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
    }
    typeAndEnter('正文中才有的内容');
    expect(onSelectDoc).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('没有找到相关内容');
    typeAndEnter('Beta');
    expect(listDocs).not.toHaveBeenCalled();
    expect(onSelectDoc).toHaveBeenCalledExactlyOnceWith('b');
    expect(
      document.getElementById(input.getAttribute('aria-activedescendant')!)?.textContent,
    ).toContain('Beta');
    expect(host.textContent).not.toContain('Alpha');
  });

  it('shows metadata after dwell, dismisses on Escape and never requests article bodies', async () => {
    vi.useFakeTimers();
    const getDoc = vi.fn((id: string) =>
      Promise.resolve({
        ok: true,
        value: { id, contentMd: '## 标题\n\n未打开的笔记摘要' },
      }),
    );
    vi.stubGlobal('clipopoBridge', { getDoc });
    const onSelect = vi.fn();
    const render = (updatedAt: string) =>
      act(() =>
        root.render(
          <SidebarDocRow
            doc={makeDoc({ id: 'other', title: '其他笔记', updatedAt })}
            hoverPreview
            isActive={false}
            onSelect={onSelect}
          />,
        ),
      );
    render('2026-12-20T01:00:00Z');
    const row = host.querySelector('button')!;
    vi.stubGlobal('innerWidth', 450);
    vi.stubGlobal('innerHeight', 320);
    vi.spyOn(row.parentElement!, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(8, 268, 224, 32),
    );
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(320);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100);
    const hover = async () => {
      act(() => {
        row.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
    };
    act(() => {
      row.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
      vi.advanceTimersByTime(399);
      window.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(100);
    });
    expect(host.querySelector('div[role=tooltip]')).toBeNull();
    await hover();
    expect(host.querySelector('div[role="tooltip"]')?.textContent).toContain('120 字');
    expect(getDoc).not.toHaveBeenCalled();
    // No space to the left or right. Place the preview above, without covering the row.
    const preview = host.querySelector<HTMLElement>('div[role="tooltip"]')!;
    expect(preview.style.left).toBe('8px');
    expect(preview.style.top).toBe('162px');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(host.querySelector('div[role="tooltip"]')).toBeNull();
    await hover();
    expect(host.querySelector('div[role=tooltip]')?.textContent).toContain('其他笔记');
    render('2026-12-21T01:00:00Z');
    await act(async () => {
      await Promise.resolve();
    });
    expect(host.querySelector('div[role=tooltip]')?.textContent).toContain(
      formatDocFullTime('2026-12-21T01:00:00Z'),
    );
    expect(getDoc).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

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
    expect(menuTriggerB?.closest('[data-menu-open]')).not.toBeNull();
    expect(document.querySelector('[role=menu]')?.getAttribute('data-side')).toBe('right');
    act(() => {
      menuTriggerB?.dispatchEvent(
        new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }),
      );
      document
        .querySelector('[role=menu]')
        ?.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    });
    expect(menuTriggerB?.closest('[data-menu-open]')).not.toBeNull();
    expect(host.querySelector('div[role=tooltip]')).toBeNull();
    const dangerItem = document.querySelector<HTMLButtonElement>('button[data-danger="true"]');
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
