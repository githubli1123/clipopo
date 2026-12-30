import type { LoggerPort } from '@clipopo/core';
import { throwAppError, toAppException } from '@clipopo/shared';
import { dialog } from 'electron';
import {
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
    'getCloudDocument' | 'requireAuthSession' | 'workspaceSignal'
  >;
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
      return videoQueue.enqueueVideoUrls(input);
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
      videoDocument(input.docId);
      const res = await remoteVideoRunner.releaseArchivedVideo({
        docId: input.docId,
        mediaId: input.mediaId,
      });
      if (!res.ok) {
        throw toAppException(res.error);
      }
      return toDocDto(res.value);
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
