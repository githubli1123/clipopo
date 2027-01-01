// @vitest-environment jsdom
import { act, useLayoutEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
  ClipEnqueueResult,
  ClipopoDesktopBridge,
  ClipQueueUpdateEvent,
  ClipTaskDto,
} from '../../shared/ipc.js';
import { App } from './App.js';
import type { DocumentCanvasProps } from './components/DocumentCanvas.js';

const flush = vi.fn<() => Promise<boolean>>();
const showToast = vi.fn();
const refreshAll = vi.fn<() => Promise<void>>();
const enqueueClips = vi.fn<ClipopoDesktopBridge['enqueueClips']>();
const enqueueVideoUrls = vi.fn();
const reparseArticleDoc = vi.fn<ClipopoDesktopBridge['reparseArticleDoc']>();
const retryClipTask = vi.fn<ClipopoDesktopBridge['retryClipTask']>();
let update: (event: ClipQueueUpdateEvent) => void;
let account: string;
let readOnly: boolean;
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
  syncSeq: 1,
}));

vi.mock('./appearance/bootstrap.js', () => {
  const snapshot = { theme: 'light', preferences: { hoverPreview: false } };
  return { appearance: { getSnapshot: () => snapshot, subscribe: () => () => undefined } };
});
vi.mock('./hooks/useDesktopSession.js', () => ({
  useDesktopSession: () => ({ accountKey: account }),
}));
vi.mock('./hooks/useClipopoApp.js', () => ({
  useClipopoApp() {
    const [activeId, setActiveId] = useState('0');
    return {
      docs,
      activeDoc: docs.find((doc) => doc.id === activeId),
      setActiveId,
      showToast,
      authState: {
        authenticated: true,
        user: { id: account },
        serverUrl: 'https://server.example',
      },
      refreshAll,
      readOnly,
      filterKind: 'all',
    };
  },
}));
vi.mock('./hooks/useVideoQueue.js', () => ({
  useVideoQueue: () => ({ jobs: [], setActiveJobId: vi.fn(), enqueueVideoUrls }),
}));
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

beforeEach(async () => {
  account = 'one';
  readOnly = false;
  refreshAll.mockResolvedValue(undefined);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.stubGlobal('clipopoBridge', {
    enqueueClips,
    reparseArticleDoc,
    retryClipTask,
    listClipTasks: () => Promise.resolve({ ok: true, value: [] }),
    onClipQueueUpdate: (listener: typeof update) => {
      update = listener;
      return vi.fn();
    },
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('innerWidth', 1200);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await renderApp();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function renderApp() {
  return act(() => {
    root.render(<App />);
    return Promise.resolve();
  });
}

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

const first = { url: 'https://example.com/first', docId: '1' };
const second = { url: 'https://example.com/second', docId: '0' };
const task: ClipTaskDto = {
  id: 'task-1',
  url: first.url,
  displayTitle: '示例网页',
  status: 'queued',
  stage: 'queued',
  message: '已提交，等待接单',
  error: null,
  createdAt: '2026-12-29T00:00:00Z',
  updatedAt: '2026-12-29T00:00:00Z',
};

function response(result: Partial<ClipEnqueueResult>) {
  return {
    ok: true as const,
    traceId: 'trace',
    value: { enqueued: [], skippedDuplicates: 0, duplicates: [], ...result },
  };
}

function click(label: string) {
  return act(() => {
    button(label).click();
    return Promise.resolve();
  });
}

async function submit(urls: string[]) {
  const trigger = host.querySelector<HTMLButtonElement>('aside button')!;
  act(() => {
    trigger.focus();
    trigger.click();
  });
  const input = host.querySelector('textarea')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      input,
      urls.join('\n'),
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(() => {
    host.querySelector<HTMLButtonElement>('[type=submit]')!.click();
    return Promise.resolve();
  });
  return trigger;
}

it('uses a server task to overwrite or copy a duplicate video and keeps an unsaved draft', async () => {
  const url = 'https://www.youtube.com/watch?v=preview';
  const docId = '0';
  enqueueVideoUrls.mockResolvedValue([{ url, docId }]);
  reparseArticleDoc.mockResolvedValue({
    ok: true,
    traceId: 'task',
    value: { ...task, url, video: true },
  });
  await click('编辑');
  flush.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await submit([url]);
  await click('重新抓取并覆盖');
  expect(reparseArticleDoc).not.toHaveBeenCalled();
  expect(host.querySelector('dialog [role=alert]')).not.toBeNull();
  await click('重新抓取并覆盖');
  expect(reparseArticleDoc).toHaveBeenCalledExactlyOnceWith({
    docId,
    mode: 'full',
    targetMode: 'overwrite',
  });
  expect(host.querySelector('dialog')).toBeNull();
  await submit([url]);
  await click('另存为新篇');
  expect(reparseArticleDoc).toHaveBeenLastCalledWith({ docId, mode: 'full', targetMode: 'copy' });
  expect(enqueueClips).not.toHaveBeenCalled();
  expect(flush).toHaveBeenCalledTimes(2);
});

it('opens an existing document only after saving the current draft and restores focus', async () => {
  await click('编辑');
  flush.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  enqueueClips.mockResolvedValueOnce(response({ duplicates: [first] }));
  const trigger = await submit([first.url]);
  expect(document.activeElement).toBe(button('打开已有文档'));
  await click('打开已有文档');
  expect(host.querySelector('dialog [role=alert]')?.textContent).toContain('草稿尚未保存');
  expect(host.querySelector('header strong')?.textContent).toBe('地图');
  expect(refreshAll).not.toHaveBeenCalled();
  await click('打开已有文档');
  expect(host.querySelector('header strong')?.textContent).toBe('图例');
  expect(refreshAll).toHaveBeenCalledOnce();
  expect(enqueueClips).toHaveBeenCalledExactlyOnceWith({ urls: [first.url] });
  expect(host.querySelector('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it('handles each duplicate independently and retains only failed links for ordinary resubmission', async () => {
  const failedUrl = 'https://example.com/failed';
  const urls = [first.url, second.url, failedUrl, 'https://example.com/new'];
  const pending = Promise.withResolvers<ReturnType<typeof response>>();
  enqueueClips
    .mockResolvedValueOnce(
      response({
        duplicates: [first, second],
        enqueued: [task],
        failed: [{ url: failedUrl, error: '网络超时' }],
      }),
    )
    .mockResolvedValueOnce(response({ enqueued: [task] }))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(response({ enqueued: [task] }))
    .mockResolvedValueOnce(response({ enqueued: [task] }));
  await submit(urls);
  expect(enqueueClips).toHaveBeenNthCalledWith(1, { urls });
  expect(host.querySelector('dialog')?.textContent).toContain(first.url);
  await click('重新抓取并覆盖');
  expect(enqueueClips).toHaveBeenNthCalledWith(2, {
    urls: [first.url],
    overwriteDocId: first.docId,
  });
  expect(host.querySelector('dialog')?.textContent).toContain(second.url);
  await click('另存为新篇');
  expect(button('另存为新篇').getAttribute('aria-busy')).toBe('true');
  expect(host.querySelector('dialog button:enabled')).toBeNull();
  act(() => {
    host.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
  });
  expect(host.querySelector('dialog')?.textContent).toContain(second.url);
  await act(async () => {
    pending.resolve(response({ failed: [{ url: second.url, error: '另存请求失败' }] }));
    await pending.promise;
  });
  expect(host.querySelector('dialog [role=alert]')?.textContent).toContain('另存请求失败');
  await click('另存为新篇');
  expect(enqueueClips).toHaveBeenNthCalledWith(3, { urls: [second.url], saveAsNew: true });
  expect(enqueueClips).toHaveBeenNthCalledWith(4, { urls: [second.url], saveAsNew: true });
  expect(host.querySelector('textarea')?.value).toBe(failedUrl);
  expect(host.querySelector('dialog [role=alert]')?.textContent).toContain('网络超时');
  await click('开始后台采集');
  expect(enqueueClips).toHaveBeenNthCalledWith(5, { urls: [failedUrl] });
  expect(host.querySelector('dialog')).toBeNull();
});

it('protects an open draft against overwrite and allows skipping or cancelling without sending', async () => {
  await click('编辑');
  enqueueClips.mockResolvedValueOnce(response({ duplicates: [second, first] }));
  flush.mockResolvedValueOnce(false);
  await submit([second.url, first.url]);
  await click('重新抓取并覆盖');
  expect(host.querySelector('dialog [role=alert]')?.textContent).toContain('草稿尚未保存');
  await click('跳过这条');
  expect(host.querySelector('dialog')?.textContent).toContain(first.url);
  await click('取消');
  expect(enqueueClips).toHaveBeenCalledOnce();
  expect(host.querySelector('dialog')).toBeNull();
  expect(host.querySelector('header strong')?.textContent).toBe('地图');
});

it('disables writes offline and drops pending duplicate choices and task updates after an account change', async () => {
  enqueueClips.mockResolvedValueOnce(response({ duplicates: [first] }));
  await submit([first.url]);
  readOnly = true;
  act(() => {
    update({ tasks: [task] });
    root.render(<App />);
  });
  expect(button('另存为新篇').disabled).toBe(true);
  expect(button('重新抓取并覆盖').disabled).toBe(true);
  expect(button('打开已有文档').disabled).toBe(false);
  const staleUpdate = update;
  account = 'two';
  await renderApp();
  act(() =>
    staleUpdate({ tasks: [task], completed: { taskId: 'job', docId: '1', title: '旧账号' } }),
  );
  expect(host.querySelector('dialog')).toBeNull();
  expect(host.textContent).not.toContain(task.displayTitle);
  expect(refreshAll).not.toHaveBeenCalled();
  account = 'one';
  await renderApp();
  expect(host.querySelector('dialog')).toBeNull();
});

it('reports missing video materials without switching away from the current document', () => {
  const completed = { taskId: 'job', docId: '1', title: '海边' };
  const degradedReasons = ['未获取平台字幕', '原片未上云', '仅获取 1 张视频画面'];
  act(() => update({ tasks: [], completed: { ...completed, degradedReasons } }));
  expect(showToast).toHaveBeenCalledExactlyOnceWith(
    '视频笔记已保存，未获取平台字幕、原片未上云、仅获取 1 张视频画面 ·「海边」',
  );
  expect(host.querySelector('header strong')?.textContent).toBe('地图');
  const long = { ...completed, degradedReasons, title: '🎬'.repeat(250) };
  act(() => update({ tasks: [], completed: long }));
  expect(showToast).toHaveBeenLastCalledWith(expect.stringContaining('🎬'.repeat(40) + '…」'));
  act(() => update({ tasks: [], completed: { ...completed, degradedReasons: [] } }));
  expect(showToast).toHaveBeenLastCalledWith('剪藏完成：「海边」');
});

it('deduplicates repeated sync errors, follows a retried task and opens only its result', async () => {
  const failed: ClipTaskDto = {
    ...task,
    status: 'failed',
    stage: 'extracting',
    failedStage: 'cleaning',
    error: '提取正文失败，内容为空',
  };
  const retried = { ...task, id: 'retry' };
  retryClipTask.mockResolvedValueOnce({ ok: true, traceId: 'retry', value: retried });
  act(() => {
    update({ tasks: [failed], syncError: '连接中断' });
    update({ tasks: [failed], syncError: '连接中断' });
  });
  expect(showToast).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('连接中断'));
  await click('示例网页，采集失败');
  expect(host.querySelector('[role=alert]')?.textContent).toContain('提取正文失败，内容为空');
  await click('重新采集');
  expect(retryClipTask).toHaveBeenCalledWith(task.id);
  act(() =>
    update({ tasks: [retried], completed: { taskId: 'other', docId: '1', title: '后台任务' } }),
  );
  expect(host.textContent).toContain('已提交，等待接单');
  expect(host.textContent).not.toContain('采集失败');
  act(() => update({ tasks: [], completed: { taskId: 'retry', docId: '1', title: '图例' } }));
  expect(showToast).toHaveBeenLastCalledWith('剪藏完成：「图例」');
  expect(host.querySelector('header strong')?.textContent).toBe('图例');
  expect(refreshAll).toHaveBeenCalledTimes(2);
});
