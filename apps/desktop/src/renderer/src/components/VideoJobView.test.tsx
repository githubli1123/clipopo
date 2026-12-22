import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { VideoJobDto } from '../../../shared/ipc.js';
import { VideoJobView } from './VideoJobView.js';

function createJob(overrides: Partial<VideoJobDto> = {}): VideoJobDto {
  return {
    id: 'job-1',
    sourceKind: 'regenerate_note',
    docId: 'doc-1',
    sourceLabel: 'merged',
    displayTitle: '重新总结：merged',
    syncPolicy: 'inherit',
    status: 'running',
    stage: 'summarizing',
    message: 'AI 思考中（已思考 320 字）...',
    steps: [
      {
        stage: 'subtitles',
        method: 'cache_hit',
        detail: '命中本地字幕缓存（345 段）',
        ts: '2026-12-22T07:00:05.000Z',
      },
    ],
    queuePosition: 0,
    error: null,
    createdAt: '2026-12-22T07:00:00.000Z',
    updatedAt: '2026-12-22T07:01:00.000Z',
    ...overrides,
  };
}

describe('VideoJobView', () => {
  it('renders live streaming progress, stage steps, and return button for running regenerate job', () => {
    const html = renderToStaticMarkup(
      <VideoJobView
        job={createJob()}
        onCancel={vi.fn()}
        onRetry={vi.fn()}
        onDismiss={vi.fn()}
        onCopySource={vi.fn()}
        onOpenDoc={vi.fn()}
      />,
    );

    expect(html).toContain('重新生成 AI 笔记');
    expect(html).toContain('重新总结：merged');
    expect(html).toContain('处理中');
    expect(html).toContain('AI 思考中（已思考 320 字）...');
    expect(html).toContain('执行轨迹');
    expect(html).toContain('cache_hit');
    expect(html).toContain('AI 总结');
    expect(html).toContain('返回原文档');
    expect(html).toContain('取消任务');
  });

  it('renders error details with retry and dismiss actions when job fails', () => {
    const html = renderToStaticMarkup(
      <VideoJobView
        job={createJob({
          sourceKind: 'local_file',
          docId: undefined,
          sourceLabel: 'demo.mp4',
          displayTitle: 'demo.mp4',
          status: 'failed',
          stage: 'transcribing',
          error: 'ASR 转写超时（超过 180 秒）',
        })}
        onCancel={vi.fn()}
        onRetry={vi.fn()}
        onDismiss={vi.fn()}
        onCopySource={vi.fn()}
      />,
    );

    expect(html).toContain('本地视频导入');
    expect(html).toContain('任务失败');
    expect(html).toContain('ASR 转写超时（超过 180 秒）');
    expect(html).toContain('移除任务');
    expect(html).toContain('重新运行');
    expect(html).not.toContain('返回原文档');
  });
});
