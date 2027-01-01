// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClipTaskDto, VideoJobDto } from '../../../shared/ipc.js';
import { ClipTaskView } from './ClipTaskView.js';
import { MarkdownImage } from './MarkdownImage.js';
import { SidebarTaskRow } from './SidebarTaskRow.js';
import { VerificationNotice } from './VerificationNotice.js';
import { findActiveReparseForDoc } from '../utils/reparse.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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

describe('Phase 6 task & media feedback states', () => {
  it('offers verification actions on return without switching documents or claiming success', async () => {
    vi.useFakeTimers();
    try {
      const verifyClipTask = vi.fn().mockResolvedValue(undefined);
      const task: ClipTaskDto = {
        id: 'pending',
        docId: 'stub',
        url: 'https://example.org/story',
        displayTitle: 'Example',
        status: 'running',
        stage: 'waiting_user',
        message: '已看到正文了吗？',
        error: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        verificationExpiresAt: new Date(Date.now() + 5000).toISOString(),
        verificationPageClosed: true,
      };
      expect(findActiveReparseForDoc('another', [task], [])).toBeNull();
      expect(findActiveReparseForDoc('stub', [task], [])).toMatchObject({
        taskId: 'pending',
        label: '等待继续采集',
        verification: 'closed',
      });
      function render(activeTaskId: string | null, closed: boolean) {
        act(() =>
          root.render(
            <VerificationNotice
              queue={{
                tasks: [{ ...task, verificationPageClosed: closed }],
                activeTaskId,
                verifyClipTask,
              }}
            />,
          ),
        );
      }
      render(null, false);
      expect(host.textContent).toBe('');
      render('pending', true);
      expect(host.textContent).toBe('');
      render(null, true);
      expect(host.textContent).toContain('example.org');
      expect(host.textContent).not.toContain('验证通过');
      expect(verifyClipTask).not.toHaveBeenCalled();
      for (const button of host.querySelectorAll('button')) {
        await act(async () => {
          button.click();
          await Promise.resolve();
        });
      }
      expect(verifyClipTask.mock.calls).toEqual([
        [{ taskId: 'pending', action: 'takeover' }],
        [{ taskId: 'pending', action: 'resume' }],
      ]);
      task.error = task.message = '还没读到正文，请重新打开网页。';
      render(null, true);
      expect(host.querySelector('[role="status"]')?.textContent).toContain('还没读到正文');
      expect([...host.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
        '重新打开网页',
      ]);
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(host.textContent).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders waiting and failed ClipTaskView states with actionable controls', async () => {
    const verified = Promise.withResolvers<void>();
    const onVerify = vi.fn(() => verified.promise);
    const onCancel = vi.fn();
    const onRetry = vi.fn();
    const onDismiss = vi.fn();
    const onCopyUrl = vi.fn();
    const task: ClipTaskDto = {
      id: 't1',
      url: 'https://example.com/post',
      displayTitle: '示例网页',
      status: 'running',
      stage: 'waiting_user',
      message: '请完成人机验证',
      siteLabel: 'Example',
      error: null,
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
    };

    act(() =>
      root.render(
        <ClipTaskView
          onVerify={onVerify}
          task={task}
          onCancel={onCancel}
          onRetry={onRetry}
          onDismiss={onDismiss}
          onCopyUrl={onCopyUrl}
        />,
      ),
    );
    expect(host.textContent).toContain('等待人工验证');
    expect(onVerify).not.toHaveBeenCalled();
    await act(async () => {
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '去验证接管')
        ?.click();
      verified.resolve();
      await verified.promise;
    });
    expect(onVerify).toHaveBeenCalledWith({ taskId: 't1', action: 'takeover' });
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="复制来源链接"]')?.click());
    expect(onCopyUrl).toHaveBeenCalledWith('https://example.com/post');
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('取消采集'))
        ?.click(),
    );
    expect(onCancel).toHaveBeenCalledWith('t1');

    act(() =>
      root.render(
        <ClipTaskView
          task={{
            ...task,
            verificationExpiresAt: new Date(Date.now() + 60000).toISOString(),
            verificationPageClosed: true,
            message: '还没读到正文，请重新打开网页。',
            error: '还没读到正文，请重新打开网页。',
          }}
          onVerify={onVerify}
          onCancel={onCancel}
          onRetry={onRetry}
          onDismiss={onDismiss}
          onCopyUrl={onCopyUrl}
        />,
      ),
    );
    expect(host.textContent).toContain('需重新打开网页');
    expect(host.textContent).not.toContain('继续采集');
    expect(host.querySelector('[role="status"]')?.textContent).toContain('还没读到正文');

    act(() =>
      root.render(
        <ClipTaskView
          task={{
            ...task,
            status: 'failed',
            stage: 'extracting',
            failedStage: 'cleaning',
            error: '清洗失败，正文为空',
          }}
          onVerify={onVerify}
          onOpenBrowser={vi.fn()}
          onCancel={onCancel}
          onRetry={onRetry}
          onDismiss={onDismiss}
          onCopyUrl={onCopyUrl}
        />,
      ),
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('清洗失败，正文为空');
    expect(host.textContent).not.toMatch(/打开现场记录|内置浏览器登录/);
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('重新采集'))
        ?.click(),
    );
    expect(onRetry).toHaveBeenCalledWith('t1');
  });

  it('shows live cloud charges, cancels the correct job and keeps a failed step out of article retry', () => {
    const onCancel = vi.fn();
    const task: ClipTaskDto = {
      id: 'video',
      displayTitle: '视频',
      url: 'https://youtu.be/example',
      stage: 'processing_ai',
      error: null,
      status: 'running',
      message: '正在使用 Pro 总结内容',
      credits: { estimated: 12, reserved: 9, consumed: 2, activeService: 'pro' },
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
    };
    const render = (item: ClipTaskDto) =>
      act(() =>
        root.render(
          <ClipTaskView
            task={item}
            onCancel={onCancel}
            onVerify={vi.fn()}
            onDismiss={vi.fn()}
            onRetry={vi.fn()}
            onCopyUrl={vi.fn()}
          />,
        ),
      );
    render(task);
    for (const text of [
      '云端分析中',
      '预估 12 分',
      '预留 9 分',
      '已消耗 2 分',
      '中止后退回当前预留',
    ])
      expect(host.textContent).toContain(text);
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '中止处理')
        ?.click(),
    );
    expect(onCancel).toHaveBeenCalledWith('video');
    render({
      ...task,
      status: 'failed',
      error: '图文总结失败',
      credits: { estimated: 12, reserved: 0, consumed: 2 },
    });
    expect(host.textContent).toContain('预留 0 分');
    expect(host.textContent).not.toMatch(/中止处理|重新采集|中止后退回/);
  });

  it('keeps queue and live progress in the preview while the title stays fixed', () => {
    vi.useFakeTimers();
    const task: ClipTaskDto = {
      id: 'q1',
      url: 'https://www.example.com/post',
      displayTitle: '网页示例',
      status: 'queued',
      stage: 'queued',
      siteLabel: 'Example',
      message: '等待执行',
      error: null,
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
    };
    const render = (item: ClipTaskDto) =>
      act(() =>
        root.render(<SidebarTaskRow task={item} active={false} hoverPreview onSelect={vi.fn()} />),
      );
    try {
      render(task);
      const main = host.querySelector('button')!;
      expect(main.textContent).toBe('网页示例');
      expect(main.getAttribute('aria-label')).toBe('网页示例，正在排队');
      act(() => {
        main.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
        vi.advanceTimersByTime(400);
      });
      const preview = host.querySelector('[role=tooltip]');
      expect(preview?.textContent).toContain('网页剪藏 · example.com');
      expect(preview?.textContent).toContain('正在排队 · 等待执行');
      render({
        ...task,
        status: 'running',
        stage: 'loading',
        message: '正在打开页面并等待正文就绪',
      });
      expect(main.textContent).toBe('网页示例');
      expect(preview?.textContent).toContain('正在采集 · 正在打开页面并等待正文就绪');
      expect(preview?.textContent).not.toContain('排队');
      render({
        ...task,
        status: 'failed',
        stage: 'extracting',
        failedStage: 'cleaning',
        error: '清洗失败，正文为空',
      });
      expect(preview?.textContent).toContain('采集失败 · 清洗失败，正文为空');
    } finally {
      vi.useRealTimers();
    }
  });

  it('prevents row action clicks in SidebarTaskRow from triggering selection', () => {
    vi.useFakeTimers();
    const onSelectJob = vi.fn();
    const onRetryJob = vi.fn();
    const onDismissJob = vi.fn();
    const job: VideoJobDto = {
      id: 'j1',
      sourceKind: 'url',
      sourceLabel: 'https://example.com/video',
      displayTitle: '视频任务',
      status: 'failed',
      stage: 'downloading',
      message: '下载失败',
      steps: [],
      queuePosition: 0,
      error: '403 Forbidden',
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
    };

    act(() =>
      root.render(
        <SidebarTaskRow
          task={job}
          active={false}
          hoverPreview
          onSelect={onSelectJob}
          onCancel={vi.fn()}
          onRetry={onRetryJob}
          onDismiss={onDismissJob}
        />,
      ),
    );

    expect(host.querySelector('button[title]')).toBeNull();
    expect(host.textContent).not.toContain('403 Forbidden');
    const main = host.querySelector<HTMLButtonElement>('button[aria-label="视频任务，采集失败"]');
    act(() => {
      main?.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
      vi.advanceTimersByTime(400);
    });
    vi.useRealTimers();
    expect(host.querySelector('div[role=tooltip]')?.textContent).toContain('403 Forbidden');
    act(() =>
      host.querySelector<HTMLButtonElement>('button[aria-label="重试「视频任务」"]')?.click(),
    );
    act(() =>
      host.querySelector<HTMLButtonElement>('button[aria-label="移除「视频任务」"]')?.click(),
    );
    expect(onRetryJob).toHaveBeenCalledWith('j1');
    expect(onDismissJob).toHaveBeenCalledWith('j1');
    expect(onSelectJob).not.toHaveBeenCalled();
  });

  it('shows accessible fallback and retries image loading in MarkdownImage', () => {
    act(() => root.render(<MarkdownImage src="https://example.com/broken.png" alt="示意图" />));
    const img = host.querySelector('img');
    expect(img).not.toBeNull();
    act(() => {
      img?.dispatchEvent(new Event('error'));
    });
    expect(host.textContent).toContain('图片加载失败：示意图');
    const retryBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent === '重试',
    );
    act(() => retryBtn?.click());
    expect(host.querySelector('img')).not.toBeNull();
  });
});
