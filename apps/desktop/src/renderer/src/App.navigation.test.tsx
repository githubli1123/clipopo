// @vitest-environment jsdom
import { act, useLayoutEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from './App.js';
import type { DocumentCanvasProps } from './components/DocumentCanvas.js';

const flush = vi.fn<() => Promise<boolean>>();
const showToast = vi.fn();
const docs = ['地图', '图例'].map((title, i) => ({
  id: String(i),
  title,
  kind: 'note',
  sourceUrl: null,
  wordCount: 40,
  contentMd: title,
  tags: [],
  updatedAt: '2026-12-27T10:00:00Z',
  syncStatus: 'synced',
}));

vi.mock('./appearance/bootstrap.js', () => {
  const snapshot = { theme: 'light', preferences: { hoverPreview: false } };
  return { appearance: { getSnapshot: () => snapshot, subscribe: () => () => undefined } };
});
vi.mock('./hooks/useClipopoApp.js', () => ({
  useClipopoApp() {
    const [activeId, setActiveId] = useState('0');
    return {
      docs,
      activeDoc: docs.find((doc) => doc.id === activeId),
      setActiveId,
      showToast,
      filterKind: 'all',
    };
  },
}));
vi.mock('./hooks/useClipQueue.js', () => ({
  useClipQueue: () => ({ tasks: [], setActiveTaskId: vi.fn() }),
}));
vi.mock('./hooks/useVideoQueue.js', () => ({
  useVideoQueue: () => ({ jobs: [], setActiveJobId: vi.fn() }),
}));
vi.mock('./components/WorkspaceModals.js', () => ({ WorkspaceModals: () => null }));
vi.mock('./components/DocumentCanvas.js', () => ({
  DocumentCanvas({ flushRef, editMode }: DocumentCanvasProps) {
    useLayoutEffect(() => {
      if (flushRef) flushRef.current = editMode ? flush : null;
    }, [flushRef, editMode]);
    return null;
  },
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('innerWidth', 1200);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<App />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function button(label: string) {
  const match = Array.from(document.querySelectorAll('button')).find(
    (el) => el.getAttribute('aria-label') === label || el.textContent === label,
  );
  if (!match) throw new Error('Missing button ' + label);
  return match;
}

it('retains the history cursor on a failed editor save, then goes back and forward once', async () => {
  const title = () => host.querySelector('header strong')?.textContent;
  act(() => button('图例').click());
  act(() => button('编辑').click());
  flush.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => {
    button('后退').click();
    await Promise.resolve();
  });
  expect(title()).toBe('图例');
  expect(showToast).toHaveBeenCalledWith(expect.stringContaining('保存失败'));
  expect(button('后退').disabled).toBe(false);
  expect(button('前进').disabled).toBe(true);
  await act(async () => {
    button('后退').click();
    await Promise.resolve();
  });
  expect(title()).toBe('地图');
  expect(button('后退').disabled).toBe(true);
  act(() => button('前进').click());
  expect(title()).toBe('图例');
  expect(flush).toHaveBeenCalledTimes(2);
});

it('moves secondary commands to the menu at 450 CSS pixels and restores them when widened', () => {
  function resize(width: number) {
    vi.stubGlobal('innerWidth', width);
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
  }
  resize(450);
  expect(host.querySelector('header strong')?.textContent).toBe('地图');
  expect(button('后退')).toBeDefined();
  expect(button('编辑')).toBeDefined();
  expect(host.querySelector('header [aria-label="搜索文档"]')).toBeNull();
  act(() => button('更多操作').click());
  expect(button('搜索文档').getAttribute('role')).toBe('menuitem');
  expect(button('前进').disabled).toBe(true);
  act(() => {
    button('搜索文档').click();
  });
  resize(900);
  expect(host.querySelector('header [aria-label="搜索文档"]')).not.toBeNull();
});
