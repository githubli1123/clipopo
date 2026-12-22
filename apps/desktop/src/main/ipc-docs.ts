import type { LoggerPort } from '@clipopo/core';
import { throwAppError, toAppException } from '@clipopo/shared';
import {
  BlobsIngestImageInputSchema,
  ClipEnqueueInputSchema,
  ClipStartInputSchema,
  ClipTaskIdInputSchema,
  DocsCreateNoteInputSchema,
  DocsGetInputSchema,
  DocsListInputSchema,
  DocsSetSyncPolicyInputSchema,
  DocsUpdateInputSchema,
  EmptyIpcInputSchema,
  IPC_CHANNELS,
  type Ack,
  type DesktopDocDto,
  type DesktopDocSummaryDto,
} from '../shared/ipc.js';
import type { ClipQueueService } from './clip/clip-queue-service.js';
import type { ClipService } from './clip/clip-service.js';
import type { LocalStore } from './db/local-store.js';
import type { LocalDocument, LocalDocumentSummary } from './db/types.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';
import type { MdMirrorService } from './mirror/md-mirror.js';
import { reclaimUnreferencedBlobsNow } from './storage/blob-gc.js';
import { toByteStream, type CasBlobStore } from './storage/cas-blob-store.js';
import type { SyncEngine } from './sync/sync-engine.js';

function toDocSummaryDto(doc: LocalDocumentSummary): DesktopDocSummaryDto {
  return {
    id: doc.id,
    kind: doc.kind,
    title: doc.title,
    tags: [...doc.tags],
    sourceUrl: doc.sourceUrl,
    author: doc.author,
    publishedAt: doc.publishedAt,
    clipRule: doc.clipRule,
    wordCount: doc.wordCount,
    assetHashes: [...doc.assetHashes],
    syncPolicy: doc.syncPolicy,
    syncStatus: doc.syncStatus,
    baseVersion: doc.baseVersion,
    conflictOf: doc.conflictOf,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    deletedAt: doc.deletedAt,
  };
}

export function toDocDto(doc: LocalDocument): DesktopDocDto {
  return {
    ...toDocSummaryDto(doc),
    contentMd: doc.contentMd,
    mediaManifest: [...doc.mediaManifest],
  };
}

export function registerDocAndClipHandlers(deps: {
  readonly logger: LoggerPort;
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly mdMirror: MdMirrorService;
  readonly clipService: ClipService;
  readonly clipQueue: ClipQueueService;
  readonly syncEngine: SyncEngine;
}): void {
  const { logger, localStore, casStore, mdMirror, clipService, clipQueue, syncEngine } = deps;

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DOCS_LIST,
    logger,
    inputSchema: DocsListInputSchema,
    handler: ({ input }) =>
      localStore
        .listDocumentSummaries({
          kind: input?.kind,
          query: input?.query,
        })
        .map(toDocSummaryDto),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DOCS_GET,
    logger,
    inputSchema: DocsGetInputSchema,
    handler: ({ input }) => {
      const doc = localStore.getDocument(input.id);
      return doc ? toDocDto(doc) : null;
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DOCS_CREATE_NOTE,
    logger,
    inputSchema: DocsCreateNoteInputSchema,
    handler: async ({ input }) => {
      const doc = localStore.createDocument({
        kind: 'note',
        title: input.title,
        contentMd: input.contentMd,
        tags: input.tags,
        syncPolicy: input.syncPolicy,
      });
      await mdMirror.syncDocument(doc);
      if (doc.syncStatus === 'pending_upload') {
        syncEngine.schedulePush();
      }
      return toDocDto(doc);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DOCS_UPDATE,
    logger,
    inputSchema: DocsUpdateInputSchema,
    handler: async ({ input }) => {
      const updated = localStore.updateDocument(input.id, {
        title: input.title,
        contentMd: input.contentMd,
        tags: input.tags,
      });
      if (!updated) {
        throwAppError('NOT_FOUND', 'Document not found', { retryable: false });
      }
      await mdMirror.syncDocument(updated);
      if (updated.syncStatus === 'pending_upload') {
        syncEngine.schedulePush();
      }
      return toDocDto(updated);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DOCS_SET_SYNC_POLICY,
    logger,
    inputSchema: DocsSetSyncPolicyInputSchema,
    handler: async ({ input }) => {
      const updated = localStore.setDocumentSyncPolicy(input.id, input.syncPolicy);
      if (!updated) {
        throwAppError('NOT_FOUND', 'Document not found', { retryable: false });
      }
      await mdMirror.syncDocument(updated);
      if (
        updated.syncStatus === 'pending_upload' ||
        updated.syncStatus === 'pending_cloud_revoke'
      ) {
        syncEngine.schedulePush();
      }
      return toDocDto(updated);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DOCS_DELETE,
    logger,
    inputSchema: DocsGetInputSchema,
    handler: async ({ input }): Promise<Ack> => {
      const existing = localStore.getDocument(input.id);
      const mediaHashes = existing
        ? existing.mediaManifest
            .filter((m) => m.kind === 'video' || m.kind === 'audio')
            .map((m) => m.blobHash)
        : [];
      const deleted = localStore.softDeleteDocument(input.id);
      if (!deleted) {
        throwAppError('NOT_FOUND', 'Document not found', { retryable: false });
      }
      if (mediaHashes.length > 0) {
        await reclaimUnreferencedBlobsNow({
          localStore,
          casStore,
          logger,
          hashes: mediaHashes,
        });
      }
      await mdMirror.syncDocument(deleted);
      if (deleted.syncStatus === 'pending_upload') {
        syncEngine.schedulePush();
      }
      return { accepted: true };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.CLIP_START,
    logger,
    inputSchema: ClipStartInputSchema,
    handler: async ({ input }) => {
      const res = await clipService.clipUrl({
        url: input.url,
        syncPolicy: input.syncPolicy,
      });
      if (!res.ok) {
        throw toAppException(res.error);
      }
      return toDocDto(res.value);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.CLIP_CANCEL,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: (): Ack => {
      clipService.cancelActiveClip();
      return { accepted: true };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.CLIP_ENQUEUE,
    logger,
    inputSchema: ClipEnqueueInputSchema,
    handler: ({ input }) =>
      clipQueue.enqueue({
        urls: input.urls,
        syncPolicy: input.syncPolicy,
      }),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.CLIP_LIST_TASKS,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => clipQueue.listTasks(),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.CLIP_CANCEL_TASK,
    logger,
    inputSchema: ClipTaskIdInputSchema,
    handler: ({ input }): Ack => {
      clipQueue.cancelTask(input.taskId);
      return { accepted: true };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.CLIP_RETRY_TASK,
    logger,
    inputSchema: ClipTaskIdInputSchema,
    handler: ({ input }) => clipQueue.retryTask(input.taskId),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.CLIP_DISMISS_TASK,
    logger,
    inputSchema: ClipTaskIdInputSchema,
    handler: ({ input }): Ack => {
      clipQueue.dismissTask(input.taskId);
      return { accepted: true };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.BLOBS_INGEST_IMAGE,
    logger,
    inputSchema: BlobsIngestImageInputSchema,
    handler: async ({ input }) => {
      const res = await casStore.ingest({
        kind: 'byte_stream',
        mimeType: input.mimeType,
        stream: toByteStream(input.bytes),
      });
      if (!res.ok) {
        throw toAppException(res.error);
      }
      return res.value;
    },
  });
}
