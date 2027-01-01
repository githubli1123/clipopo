import type { VideoAnalysis } from './video/video-analysis.js';
import { splitVideoBookmarks } from './video/video-key-normalizer.js';
import type { LoggerPort } from '@clipopo/core';
import { throwAppError, toAppException } from '@clipopo/shared';
import { dialog } from 'electron';
import {
  AnalyzeVideoSchema,
  EmptyIpcInputSchema,
  IPC_CHANNELS,
  VideoAttachLocalMediaInputSchema,
  VideoEnqueueLocalInputSchema,
  VideoEnqueueUrlsInputSchema,
  VideoJobIdInputSchema,
  VideoMediaActionInputSchema,
  VideoRegenerateNoteInputSchema,
  VideoUpdateSettingsInputSchema,
  type Ack,
  type VideoSettingsDto,
} from '../shared/ipc.js';
import type { LocalStore } from './db/local-store.js';
import { toDocDto } from './ipc-docs.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';
import type { RemoteVideoRunner } from './video/remote-video-runner.js';
import type { ToolchainResolver } from './video/toolchain-resolver.js';
import type { VideoJobQueue } from './video/video-job-queue.js';
import type { VideoSettingsStore } from './video/video-settings-store.js';
import type { VideoTranscriptCache } from './video/video-transcript-cache.js';

function toVideoSettingsDto(store: VideoSettingsStore): VideoSettingsDto {
  return {
    settings: store.getSettings(),
    toolOverrides: store.getToolOverrides(),
    proxyUrl: store.getProxyUrl(),
  };
}

export function registerVideoHandlers(deps: {
  readonly logger: LoggerPort;
  readonly localStore: Pick<
    LocalStore,
    | 'listDocumentSummaries'
    | 'getCloudDocument'
    | 'getDocument'
    | 'requireAuthSession'
    | 'workspaceSignal'
  >;
  readonly videoAnalysis: VideoAnalysis;
  readonly videoQueue: VideoJobQueue;
  readonly remoteVideoRunner: RemoteVideoRunner;
  readonly videoSettingsStore: VideoSettingsStore;
  readonly toolchainResolver: ToolchainResolver;
  readonly transcriptCache?: Pick<VideoTranscriptCache, 'getStats' | 'clearAll'>;
}): void {
  const {
    logger,
    localStore,
    videoQueue,
    remoteVideoRunner,
    videoSettingsStore,
    toolchainResolver,
    transcriptCache,
  } = deps;

  function videoDocument(id: string) {
    localStore.requireAuthSession();
    const doc = localStore.getCloudDocument(id);
    if (!doc || doc.deletedAt) throwAppError('NOT_FOUND', '找不到可编辑的云端文档');
    return doc;
  }

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_ANALYZE,
    logger,
    inputSchema: AnalyzeVideoSchema,
    handler: ({ input }) =>
      deps.videoAnalysis.run(
        input,
        async (message, detail, action) =>
          (
            await dialog.showMessageBox({
              type: 'question',
              message,
              detail,
              buttons: ['取消', action],
              cancelId: 0,
              defaultId: 0,
              noLink: true,
            })
          ).response === 1,
      ),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_PICK_LOCAL_FILES,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: async () => {
      localStore.requireAuthSession();
      const scope = localStore.workspaceSignal;
      const picked = await dialog.showOpenDialog({
        properties: ['openFile', 'multiSelections'],
        filters: [
          {
            name: '视频与音频',
            extensions: [
              'mp4',
              'mkv',
              'webm',
              'mov',
              'avi',
              'm4v',
              'mp3',
              'm4a',
              'wav',
              'flac',
              'ogg',
            ],
          },
        ],
      });
      if (scope.aborted) return { canceled: true, filePaths: [] };
      return {
        canceled: picked.canceled,
        filePaths: picked.canceled ? [] : picked.filePaths,
      };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_ENQUEUE_LOCAL,
    logger,
    inputSchema: VideoEnqueueLocalInputSchema,
    handler: ({ input }) => {
      localStore.requireAuthSession();
      return videoQueue.enqueueLocalFiles(input);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_ENQUEUE_URLS,
    logger,
    inputSchema: VideoEnqueueUrlsInputSchema,
    handler: ({ input }) => {
      localStore.requireAuthSession();
      const { pending, duplicates, skipped } = splitVideoBookmarks(
        input.urls,
        localStore.listDocumentSummaries({ kind: 'video_note' }),
      );
      const result = pending.length
        ? videoQueue.enqueueVideoUrls({ urls: pending })
        : { enqueued: [], skippedDuplicates: 0 };
      return { ...result, skippedDuplicates: result.skippedDuplicates + skipped, duplicates };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_ARCHIVE_MEDIA,
    logger,
    inputSchema: VideoMediaActionInputSchema,
    handler: ({ input }) => {
      const doc = videoDocument(input.docId);
      return videoQueue.enqueueEmbeddedBackfill({
        docId: input.docId,
        mediaId: input.mediaId,
        displayTitle: doc.title,
        forceArchive: true,
      });
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_RELEASE_MEDIA,
    logger,
    inputSchema: VideoMediaActionInputSchema,
    handler: async ({ input }) => {
      const doc = videoDocument(input.docId);
      const scope = localStore.workspaceSignal;
      const cloud = doc.mediaManifest.find((item) => item.id === input.mediaId);
      const asset = localStore
        .getDocument(input.docId)
        ?.mediaManifest.find((item) => item.id === input.mediaId);
      if (!asset?.blobHash || !cloud) throwAppError('NOT_FOUND', '未找到原片');
      const { response } = await dialog.showMessageBox({
        type: 'question',
        message: '管理原片 · ' + (asset.title || doc.title),
        detail: cloud.blobHash
          ? '清理本机缓存会保留云端原片，下次播放时重新下载。移除云端原片会影响所有设备。'
          : '这份原片仅保存在本机。移除后保留笔记和封面，来源网站可能无法再次下载。',
        buttons: cloud.blobHash
          ? ['取消', '清理本机缓存', '移除云端原片…']
          : ['取消', '移除本机原片'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      scope.throwIfAborted();
      if (response === 0) return null;
      const action = response === 2 ? 'cloud' : 'local';
      if (action === 'cloud') {
        const confirmation = await dialog.showMessageBox({
          type: 'warning',
          message: '从所有设备移除此笔记的原片？',
          detail: '笔记、封面和来源链接会保留。此操作无法撤销，来源网站可能无法再次下载。',
          buttons: ['取消', '确认移除云端原片'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        scope.throwIfAborted();
        if (confirmation.response !== 1) return null;
      }
      const res = await remoteVideoRunner.releaseArchivedVideo({
        ...input,
        action,
        expectedHash: asset.blobHash,
      });
      if (!res.ok) throw toAppException(res.error);
      const message =
        action === 'cloud'
          ? '已移除这篇笔记的云端原片，笔记与封面已保留'
          : cloud.blobHash
            ? '已清理本机缓存，云端原片已保留'
            : '已解除本机原片关联，笔记与封面已保留';
      return { doc: toDocDto(res.value), message };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_ATTACH_LOCAL_MEDIA,
    logger,
    inputSchema: VideoAttachLocalMediaInputSchema,
    handler: async ({ input }) => {
      videoDocument(input.docId);
      const res = await remoteVideoRunner.attachLocalMedia({
        docId: input.docId,
        mediaId: input.mediaId,
        filePath: input.filePath,
      });
      if (!res.ok) {
        throw toAppException(res.error);
      }
      return toDocDto(res.value);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_REGENERATE_NOTE,
    logger,
    inputSchema: VideoRegenerateNoteInputSchema,
    handler: ({ input }) => {
      const doc = videoDocument(input.docId);
      return videoQueue.enqueueRegenerateNote({
        expectedVersion: doc.baseVersion,
        docId: input.docId,
        displayTitle: doc.title,
        ...(doc.sourceUrl ? { sourceUrl: doc.sourceUrl } : {}),
        reparseMode: input.reparseMode,
        targetMode: input.targetMode,
      });
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_LIST_JOBS,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => videoQueue.listJobs(),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_CANCEL_JOB,
    logger,
    inputSchema: VideoJobIdInputSchema,
    handler: ({ input }): Ack => {
      videoQueue.cancelJob(input.jobId);
      return { accepted: true };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_RETRY_JOB,
    logger,
    inputSchema: VideoJobIdInputSchema,
    handler: ({ input }) => {
      localStore.requireAuthSession();
      return videoQueue.retryJob(input.jobId);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_DISMISS_JOB,
    logger,
    inputSchema: VideoJobIdInputSchema,
    handler: ({ input }): Ack => {
      videoQueue.dismissJob(input.jobId);
      return { accepted: true };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_GET_SETTINGS,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => toVideoSettingsDto(videoSettingsStore),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_UPDATE_SETTINGS,
    logger,
    inputSchema: VideoUpdateSettingsInputSchema,
    handler: ({ input }) => {
      if (input.settings) {
        videoSettingsStore.setSettings(input.settings);
      }
      if (input.toolOverrides) {
        videoSettingsStore.setToolOverrides(input.toolOverrides);
      }
      if (input.proxyUrl !== undefined) {
        videoSettingsStore.setProxyUrl(input.proxyUrl);
      }
      return toVideoSettingsDto(videoSettingsStore);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_PROBE_TOOLCHAIN,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => toolchainResolver.probeAll(),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_GET_TRANSCRIPT_CACHE_STATS,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => transcriptCache?.getStats() ?? { count: 0, totalBytes: 0 },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_CLEAR_TRANSCRIPT_CACHE,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => ({ removedCount: transcriptCache?.clearAll() ?? 0 }),
  });
}
