import type { LoggerPort } from '@clipopo/core';
import { dialog } from 'electron';
import {
  EmptyIpcInputSchema,
  IPC_CHANNELS,
  VideoEnqueueLocalInputSchema,
  VideoJobIdInputSchema,
  VideoUpdateSettingsInputSchema,
  type Ack,
  type VideoSettingsDto,
} from '../shared/ipc.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';
import type { ToolchainResolver } from './video/toolchain-resolver.js';
import type { VideoJobQueue } from './video/video-job-queue.js';
import type { VideoSettingsStore } from './video/video-settings-store.js';

function toVideoSettingsDto(store: VideoSettingsStore): VideoSettingsDto {
  return {
    settings: store.getSettings(),
    toolOverrides: store.getToolOverrides(),
  };
}

export function registerVideoHandlers(deps: {
  readonly logger: LoggerPort;
  readonly videoQueue: VideoJobQueue;
  readonly videoSettingsStore: VideoSettingsStore;
  readonly toolchainResolver: ToolchainResolver;
}): void {
  const { logger, videoQueue, videoSettingsStore, toolchainResolver } = deps;

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_PICK_LOCAL_FILES,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: async () => {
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
      return toVideoSettingsDto(videoSettingsStore);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.VIDEO_PROBE_TOOLCHAIN,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => toolchainResolver.probeAll(),
  });
}
