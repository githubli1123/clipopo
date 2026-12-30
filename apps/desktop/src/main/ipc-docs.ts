import type { LoggerPort } from '@clipopo/core';
import { throwAppError, toAppException } from '@clipopo/shared';
import {
  BlobsIngestImageInputSchema,
  ClipEnqueueInputSchema,
  ClipReparseInputSchema,
  ClipStartInputSchema,
  ClipTaskIdInputSchema,
  DocsCreateNoteInputSchema,
  DocsGetInputSchema,
  DocsListInputSchema,
  DocsUpdateInputSchema,
  EmptyIpcInputSchema,
  IPC_CHANNELS,
  type Ack,
  type DesktopDocDto,
  type DesktopDocSummaryDto,
} from '../shared/ipc.js';
import type { DocumentMutations } from './document-mutations.js';
import type { ClipQueueService } from './clip/clip-queue-service.js';
import type { ClipService } from './clip/clip-service.js';
import type { LocalStore } from './db/local-store.js';
import type { LocalDocument, LocalDocumentSummary } from './db/types.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';
import { toByteStream, type CasBlobStore } from './storage/cas-blob-store.js';

function toDocSummaryDto(doc: LocalDocumentSummary): DesktopDocSummaryDto {
  return {
    id: doc.id,
    kind: doc.kind,
    title: doc.title,
    folderPath: doc.folderPath,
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
    syncSeq: doc.syncSeq,
    hasPreviousSnapshot: doc.hasPreviousSnapshot,
    localRev: doc.localRev,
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
  readonly documents: DocumentMutations;
  readonly clipService: ClipService;
  readonly clipQueue: ClipQueueService;
}): void {
  const { logger, localStore, casStore, documents, clipService, clipQueue } = deps;

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DOCS_LIST,
    logger,
    inputSchema: DocsListInputSchema,
    handler: ({ input }) =>
      localStore
        .listDocumentSummaries({
          kind: input?.kind,
          query: input?.query,
          deletedOnly: input?.deletedOnly,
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
    handler: async ({ input }) => toDocDto(await documents.createNote(input)),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DOCS_UPDATE,
    logger,
    inputSchema: DocsUpdateInputSchema,
    handler: async ({ input }) => {
      const { id, title, contentMd, baseVersion, forceOverwrite, folderPath, tags } = input;
      if (title === undefined && contentMd === undefined) {
        return toDocDto(await documents.changeMetadata(id, { folderPath, tags }));
      }
      const result = await documents.saveBody(id, {
        title,
        contentMd,
        baseVersion: baseVersion!,
        forceOverwrite,
      });
      return 'conflict' in result ? { conflict: toDocDto(result.conflict) } : toDocDto(result);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DOCS_DELETE,
    logger,
    inputSchema: DocsGetInputSchema,
    handler: async ({ input }): Promise<Ack> => {
      await documents.remove(input.id);
      return { accepted: true };
    },
  });
  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DOCS_RESTORE,
    logger,
    inputSchema: DocsGetInputSchema,
    handler: async ({ input }) => toDocDto(await documents.restore(input.id)),
  });
  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DOCS_ROLLBACK,
    logger,
    inputSchema: DocsGetInputSchema,
    handler: async ({ input }) => toDocDto(await documents.rollback(input.id)),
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
    channel: IPC_CHANNELS.CLIP_REPARSE_DOC,
    logger,
    inputSchema: ClipReparseInputSchema,
    handler: ({ input }) => {
      const doc = localStore.getDocument(input.docId);
      if (!doc || doc.deletedAt || doc.kind !== 'article_clip') {
        throwAppError('NOT_FOUND', '网页剪藏文档不存在', { retryable: false });
      }
      if (input.mode === 'full' && !doc.sourceUrl) {
        throwAppError('INVALID_INPUT', '当前文档缺少来源网址，无法重新采集', { retryable: false });
      }
      return clipQueue.enqueueReparse({
        docId: doc.id,
        url: doc.sourceUrl ?? `https://local.clipopo.invalid/${doc.id}`,
        title: doc.title,
        syncPolicy: doc.syncPolicy,
        mode: input.mode,
        targetMode: input.targetMode,
      });
    },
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
