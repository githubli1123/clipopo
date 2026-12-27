// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClipTaskDto, VideoJobDto } from '../../../shared/ipc.js';
import { ClipTaskView } from './ClipTaskView.js';
import { MarkdownImage } from './MarkdownImage.js';
import { SidebarVideoJobs } from './SidebarVideoJobs.js';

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
  it('renders waiting and failed ClipTaskView states with actionable controls', () => {
    const onCancel = vi.fn();
    const onRetry = vi.fn();
    const onDismiss = vi.fn();
    const onCopyUrl = vi.fn();
    const task: ClipTaskDto = {
      id: 't1',
      url: 'https://example.com/post',
      displayTitle: '示例网页',
      syncPolicy: 'inherit',
      status: 'running',
      stage: 'waiting_user',
      message: '请完成人机验证',
      siteLabel: 'Example',
      queuePosition: 0,
      error: null,
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
    };

    act(() =>
      root.render(
        <ClipTaskView
          task={task}
          onCancel={onCancel}
          onRetry={onRetry}
          onDismiss={onDismiss}
          onCopyUrl={onCopyUrl}
        />,
      ),
    );
    expect(host.textContent).toContain('等待人工验证');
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
          task={{ ...task, status: 'failed', error: '网络超时' }}
          onCancel={onCancel}
          onRetry={onRetry}
          onDismiss={onDismiss}
          onCopyUrl={onCopyUrl}
        />,
      ),
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('网络超时');
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('重新采集'))
        ?.click(),
    );
    expect(onRetry).toHaveBeenCalledWith('t1');
  });

  it('prevents row action clicks in SidebarVideoJobs from triggering selection', () => {
    const onSelectJob = vi.fn();
    const onRetryJob = vi.fn();
    const onDismissJob = vi.fn();
    const job: VideoJobDto = {
      id: 'j1',
      sourceKind: 'url',
      sourceLabel: 'https://example.com/video',
      displayTitle: '视频任务',
      syncPolicy: 'inherit',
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
        <SidebarVideoJobs
          jobs={[job]}
          activeJobId={null}
          onSelectJob={onSelectJob}
          onCancelJob={vi.fn()}
          onRetryJob={onRetryJob}
          onDismissJob={onDismissJob}
        />,
      ),
    );

    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="重试"]')?.click());
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="移除"]')?.click());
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
