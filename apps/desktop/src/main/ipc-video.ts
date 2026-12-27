import type { LoggerPort } from '@clipopo/core';
import { toAppException } from '@clipopo/shared';
import { dialog } from 'electron';
import {
  AiTestConnectionInputSchema,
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
  type AiTestConnectionResult,
  type VideoSettingsDto,
} from '../shared/ipc.js';
import type { LocalStore } from './db/local-store.js';
import { toDocDto } from './ipc-docs.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';
import { createAsrAdapter } from './video/asr-factory.js';
import { OpenAiCompatibleLlmAdapter } from './video/openai-providers.js';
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
    aiProviders: store.getAiProvidersPublic(),
  };
}

export function registerVideoHandlers(deps: {
  readonly logger: LoggerPort;
  readonly localStore: Pick<LocalStore, 'getDocument' | 'workspaceSignal'>;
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

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_PICK_LOCAL_FILES,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: async () => {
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
    handler: ({ input }) =>
      videoQueue.enqueueLocalFiles({
        filePaths: input.filePaths,
        syncPolicy: input.syncPolicy,
      }),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_ENQUEUE_URLS,
    logger,
    inputSchema: VideoEnqueueUrlsInputSchema,
    handler: ({ input }) =>
      videoQueue.enqueueVideoUrls({
        urls: input.urls,
        syncPolicy: input.syncPolicy,
      }),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_ARCHIVE_MEDIA,
    logger,
    inputSchema: VideoMediaActionInputSchema,
    handler: ({ input }) => {
      const displayTitle = localStore.getDocument(input.docId)?.title;
      return videoQueue.enqueueEmbeddedBackfill({
        docId: input.docId,
        mediaId: input.mediaId,
        ...(displayTitle ? { displayTitle } : {}),
        forceArchive: true,
      });
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_RELEASE_MEDIA,
    logger,
    inputSchema: VideoMediaActionInputSchema,
    handler: async ({ input }) => {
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
      const displayTitle = localStore.getDocument(input.docId)?.title;
      return videoQueue.enqueueRegenerateNote({
        docId: input.docId,
        ...(displayTitle ? { displayTitle } : {}),
        noteStyle: input.noteStyle,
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
    handler: ({ input }) => videoQueue.retryJob(input.jobId),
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
      if (input.aiProviders) {
        videoSettingsStore.updateAiProviders(input.aiProviders);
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
    channel: IPC_CHANNELS.VIDEO_TEST_AI_CONNECTION,
    logger,
    inputSchema: AiTestConnectionInputSchema,
    handler: async ({ input }): Promise<AiTestConnectionResult> => {
      if (input.kind === 'llm') {
        const stored = videoSettingsStore.getResolvedLlmConfig(false);
        const baseUrl = (input.baseUrl ?? stored?.baseUrl ?? '').trim();
        const model = (input.model ?? stored?.model ?? '').trim();
        const apiKey =
          input.apiKey !== undefined ? input.apiKey.trim() : (stored?.apiKey ?? '').trim();
        if (!baseUrl || !model || !apiKey) {
          return {
            ok: false,
            message: '请先填写完整的 LLM Base URL、模型与 API Key',
            latencyMs: 0,
          };
        }
        const res = await new OpenAiCompatibleLlmAdapter(
          {
            baseUrl,
            apiKey,
            model,
          },
          undefined,
          logger,
        ).testConnection();
        return res.ok
          ? {
              ok: true,
              message: `LLM 连接成功（${res.value.model}）`,
              latencyMs: res.value.latencyMs,
            }
          : { ok: false, message: res.error.message, latencyMs: 0 };
      }
      const stored = videoSettingsStore.getResolvedAsrConfig(false);
      const baseUrl = (input.baseUrl ?? stored?.baseUrl ?? '').trim();
      const model = (input.model ?? stored?.model ?? '').trim();
      const apiKey =
        input.apiKey !== undefined ? input.apiKey.trim() : (stored?.apiKey ?? '').trim();
      const protocol = input.protocol ?? stored?.protocol;
      if (!baseUrl || !model || !apiKey) {
        return { ok: false, message: '请先填写完整的 ASR Base URL、模型与 API Key', latencyMs: 0 };
      }
      const res = await createAsrAdapter({
        protocol,
        baseUrl,
        apiKey,
        model,
      }).testConnection();
      return res.ok
        ? {
            ok: true,
            message: `ASR 连接成功（${res.value.model}）`,
            latencyMs: res.value.latencyMs,
          }
        : { ok: false, message: res.error.message, latencyMs: 0 };
    },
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
