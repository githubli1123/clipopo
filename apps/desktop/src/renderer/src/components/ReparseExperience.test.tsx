// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopDocDto, DesktopDocSummaryDto } from '../../../shared/ipc.js';
import { DocumentReparseBanner } from './DocumentReparseBanner.js';
import { HeaderBar } from './HeaderBar.js';
import { ReparseModal } from './ReparseModal.js';
import { RightOutlinePanel } from './RightOutlinePanel.js';
import { SidebarDocRow } from './SidebarDocRow.js';

let host: HTMLDivElement;
let root: Root;

function makeDoc(overrides?: Partial<DesktopDocDto>): DesktopDocDto {
  return {
    id: 'doc-1',
    kind: 'article_clip',
    title: '深度长文示例',
    contentMd: '这是一篇内容完整的网页剪藏正文，包含足够多的字数用于验证健康文档不展示降级横幅。',
    tags: ['架构', '阅读'],
    sourceUrl: 'https://example.com/post/1',
    author: '作者甲',
    publishedAt: null,
    clipRule: 'generic',
    wordCount: 320,
    assetHashes: [],
    mediaManifest: [],
    syncStatus: 'synced',
    syncSeq: 1,
    baseVersion: 0,
    localRev: 1,
    createdAt: '2026-12-27T08:00:00.000Z',
    updatedAt: '2026-12-28T08:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

function makeSummary(doc: DesktopDocDto): DesktopDocSummaryDto {
  return {
    id: doc.id,
    kind: doc.kind,
    title: doc.title,
    tags: doc.tags,
    sourceUrl: doc.sourceUrl,
    author: doc.author,
    publishedAt: doc.publishedAt,
    clipRule: doc.clipRule,
    wordCount: doc.wordCount,
    assetHashes: doc.assetHashes,
    syncStatus: doc.syncStatus,
    syncSeq: doc.syncSeq,
    baseVersion: doc.baseVersion,
    localRev: doc.localRev,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    deletedAt: doc.deletedAt,
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Document re-parse experience', () => {
  it('hides banner for healthy docs and surfaces actionable banners for failed media, placeholder videos, and active jobs', () => {
    const onOpenReparse = vi.fn();
    const onQuickRepairMedia = vi.fn();
    const onOpenBrowser = vi.fn();
    const onInspectReparse = vi.fn();
    const onCancelReparse = vi.fn();

    act(() =>
      root.render(
        <DocumentReparseBanner
          doc={makeDoc()}
          editMode={false}
          onOpenReparse={onOpenReparse}
          onQuickRepairMedia={onQuickRepairMedia}
          onOpenBrowser={onOpenBrowser}
        />,
      ),
    );
    expect(host.textContent).toBe('');

    const missingMediaDoc = makeDoc({
      mediaManifest: [
        {
          id: 'img-1',
          kind: 'image',
          sourceUrl: 'https://cdn.example.com/1.png',
          blobHash: null,
          status: 'failed',
        },
      ],
    });
    act(() =>
      root.render(
        <DocumentReparseBanner
          doc={missingMediaDoc}
          editMode={false}
          onOpenReparse={onOpenReparse}
          onQuickRepairMedia={onQuickRepairMedia}
          onOpenBrowser={onOpenBrowser}
        />,
      ),
    );
    expect(host.textContent).toContain('有 1 张图片未能离线归档');
    const repairBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('补抓缺失图片'),
    );
    act(() => repairBtn?.click());
    expect(onQuickRepairMedia).toHaveBeenCalledWith('doc-1');

    const placeholderVideo = makeDoc({
      id: 'vid-1',
      kind: 'video_note',
      contentMd:
        '![封面](media://v1)\n\n> 转写来源：暂无字幕\n\n## 字幕与时间轴\n\n暂无可用字幕或转写内容。',
    });
    act(() =>
      root.render(
        <DocumentReparseBanner
          doc={placeholderVideo}
          editMode={false}
          onOpenReparse={onOpenReparse}
          onOpenBrowser={onOpenBrowser}
        />,
      ),
    );
    expect(host.textContent).toContain('未找到字幕');
    const reparseBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('重新解析...'),
    );
    act(() => reparseBtn?.click());
    expect(onOpenReparse).toHaveBeenCalledWith(placeholderVideo, {
      articleMode: undefined,
      videoMode: 'full_reparse',
    });

    const activeStatus = {
      queue: 'clip' as const,
      taskId: 'task-9',
      status: 'running' as const,
      label: '正在重新采集',
      message: '正在打开页面并等待正文就绪...',
    };
    act(() =>
      root.render(
        <DocumentReparseBanner
          doc={makeDoc()}
          editMode={false}
          activeReparse={activeStatus}
          onInspectReparse={onInspectReparse}
          onCancelReparse={onCancelReparse}
        />,
      ),
    );
    expect(host.textContent).toContain('正在重新采集：正在打开页面并等待正文就绪...');
    const inspectBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('查看进度'),
    );
    const cancelBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('取消'),
    );
    act(() => inspectBtn?.click());
    act(() => cancelBtn?.click());
    expect(onInspectReparse).toHaveBeenCalledWith(activeStatus);
    expect(onCancelReparse).toHaveBeenCalledWith(activeStatus);
  });

  it('defaults to overwrite for fresh clips, defaults to copy with warning for edited docs, and submits article & video modes', async () => {
    const onSubmitClip = vi.fn().mockResolvedValue(true);
    const onSubmitVideo = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();

    const editedArticle = makeDoc({
      localRev: 1,
      baseVersion: 3,
      mediaManifest: [
        {
          id: 'img-1',
          kind: 'image',
          sourceUrl: 'https://cdn.example.com/1.png',
          blobHash: null,
          status: 'failed',
        },
      ],
    });
    act(() =>
      root.render(
        <ReparseModal
          doc={editedArticle}
          onClose={onClose}
          onSubmitClip={onSubmitClip}
          onSubmitVideo={onSubmitVideo}
        />,
      ),
    );

    // Since degraded media suggests repair_media, switch to full to verify edited default = copy
    const fullRadio = host.querySelector<HTMLInputElement>('input[type="radio"][value="full"]');
    act(() => fullRadio?.click());
    const copyRadio = host.querySelector<HTMLInputElement>('input[type="radio"][value="copy"]');
    const overwriteRadio = host.querySelector<HTMLInputElement>(
      'input[type="radio"][value="overwrite"]',
    );
    expect(copyRadio?.checked).toBe(true);
    expect(host.textContent).not.toContain('可能有过修改');
    expect(host.textContent).toContain('这台电脑会用内置浏览器的登录状态重新访问网页');
    expect(host.textContent).toContain('另存到原目录');

    act(() => overwriteRadio?.click());
    expect(host.textContent).toContain('可能有过修改');
    expect(host.textContent).toContain('保留原目录和标签');

    const submitBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('开始重新解析'),
    );
    await act(async () => {
      submitBtn?.click();
      await Promise.resolve();
    });
    expect(onSubmitClip).toHaveBeenCalledWith({
      docId: 'doc-1',
      mode: 'full',
      targetMode: 'overwrite',
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    const placeholderVideo = makeDoc({
      id: 'vid-2',
      kind: 'video_note',
      localRev: 2,
      sourceUrl: 'https://www.bilibili.com/video/BV1xx411c7mD',
      contentMd: '![v](media://v1)\n\n> 转写来源：暂无字幕\n\n暂无可用字幕或转写内容。\n\n我的批注',
    });
    act(() =>
      root.render(
        <ReparseModal
          key="vid-2"
          doc={placeholderVideo}
          onClose={onClose}
          onSubmitClip={onSubmitClip}
          onSubmitVideo={onSubmitVideo}
        />,
      ),
    );
    const fullVideoRadio = host.querySelector<HTMLInputElement>(
      'input[type="radio"][value="full_reparse"]',
    );
    const overwriteVideoRadio = host.querySelector<HTMLInputElement>(
      'input[type="radio"][value="overwrite"]',
    );
    expect(fullVideoRadio?.checked).toBe(true);
    expect(overwriteVideoRadio?.checked).toBe(false);
    expect(host.textContent).toContain('另存到原目录，不复制标签');
    act(() => overwriteVideoRadio?.click());
    expect(host.textContent).toContain('可能有过修改');

    const submitVideoBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('开始重新解析'),
    );
    await act(async () => {
      submitVideoBtn?.click();
      await Promise.resolve();
    });
    expect(onSubmitClip).toHaveBeenLastCalledWith({
      docId: 'vid-2',
      mode: 'full',
      targetMode: 'overwrite',
    });
    expect(onSubmitVideo).not.toHaveBeenCalled();
    act(() => host.querySelector<HTMLInputElement>('input[value="subtitles_only"]')?.click());
    await act(async () => {
      submitVideoBtn?.click();
      await Promise.resolve();
    });
    expect(onSubmitVideo).toHaveBeenCalledExactlyOnceWith({
      docId: 'vid-2',
      reparseMode: 'subtitles_only',
      targetMode: 'overwrite',
    });
  });

  it.each([
    ['video:xiaohongshu', 'https://xhslink.com/o/6EqXuKxKzON', true],
    ['video:generic', 'https://media.example.org/watch?v=123', false],
    ['video:local', null, false],
  ] as const)('chooses the full reparse queue for %s', async (clipRule, sourceUrl, server) => {
    const onSubmitClip = vi.fn().mockResolvedValue(true);
    const onSubmitVideo = vi.fn().mockResolvedValue(true);
    const doc = makeDoc({
      kind: 'video_note',
      clipRule,
      sourceUrl,
      mediaManifest: [
        {
          id: 'v1',
          kind: 'video',
          sourceUrl: sourceUrl ?? 'local://import.mp4',
          status: 'local',
          blobHash: 'a'.repeat(64),
        },
      ],
    });
    act(() =>
      root.render(
        <ReparseModal
          doc={doc}
          initialVideoMode="full_reparse"
          onClose={vi.fn()}
          onSubmitClip={onSubmitClip}
          onSubmitVideo={onSubmitVideo}
        />,
      ),
    );
    expect(document.activeElement?.getAttribute('aria-label')).toBe('关闭窗口');
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-variant="primary"]')!.click();
      await Promise.resolve();
    });
    if (server) {
      expect(onSubmitClip).toHaveBeenCalledExactlyOnceWith({
        docId: doc.id,
        mode: 'full',
        targetMode: 'copy',
      });
      expect(onSubmitVideo).not.toHaveBeenCalled();
    } else {
      expect(onSubmitVideo).toHaveBeenCalledExactlyOnceWith({
        docId: doc.id,
        reparseMode: 'full_reparse',
        targetMode: 'copy',
      });
      expect(onSubmitClip).not.toHaveBeenCalled();
    }
  });
  it('exposes re-parse entry in HeaderBar, SidebarDocRow (without switching active doc), and RightOutlinePanel only for clips/videos', () => {
    const onOpenReparse = vi.fn();
    const onSelect = vi.fn();
    const onReparseRow = vi.fn();
    const clipDoc = makeDoc();
    const plainNote = makeDoc({ id: 'note-1', kind: 'note', sourceUrl: null });

    act(() =>
      root.render(
        <HeaderBar
          doc={clipDoc}
          sidebarCollapsed={false}
          inspectorOpen={false}
          wideMode={false}
          editMode={false}
          theme="light"
          onExpandSidebar={vi.fn()}
          onToggleInspector={vi.fn()}
          onToggleWideMode={vi.fn()}
          onToggleEditMode={vi.fn()}
          onToggleTheme={vi.fn()}
          onDeleteDoc={vi.fn()}
          onCopyText={vi.fn()}
          onOpenReparse={onOpenReparse}
        />,
      ),
    );
    const moreBtn = host.querySelector<HTMLButtonElement>('button[aria-label="更多操作"]');
    act(() => moreBtn?.click());
    const headerReparse = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes('重新解析...'),
    ) as HTMLButtonElement | undefined;
    expect(headerReparse).toBeDefined();
    act(() => headerReparse?.click());
    expect(onOpenReparse).toHaveBeenCalledTimes(1);

    act(() =>
      root.render(
        <SidebarDocRow
          doc={makeSummary(clipDoc)}
          isActive={false}
          hoverPreview={false}
          onSelect={onSelect}
          onReparse={onReparseRow}
        />,
      ),
    );
    const rowMenuBtn = host.querySelector<HTMLButtonElement>(
      `button[aria-label="「${clipDoc.title}」更多操作"]`,
    );
    act(() => rowMenuBtn?.click());
    const rowReparse = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes('重新解析...'),
    ) as HTMLButtonElement | undefined;
    expect(rowReparse).toBeDefined();
    act(() => rowReparse?.click());
    expect(onReparseRow).toHaveBeenCalledWith('doc-1');
    expect(onSelect).not.toHaveBeenCalled();

    act(() =>
      root.render(
        <RightOutlinePanel
          doc={plainNote}
          settings={null}
          onOpenReparse={onOpenReparse}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(host.textContent).not.toContain('重新解析...');

    act(() =>
      root.render(
        <RightOutlinePanel
          doc={clipDoc}
          settings={null}
          onOpenReparse={onOpenReparse}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(host.textContent).toContain('重新解析...');
  });
});
