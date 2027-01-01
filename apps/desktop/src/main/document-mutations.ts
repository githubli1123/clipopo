import { randomUUID } from 'node:crypto';
import { mirrorCommittedDocument, type LoggerPort } from '@clipopo/core';
import {
  throwAppError,
  toAppException,
  type PatchDocumentMetadataRequest,
  type Result,
  type SyncPushDoc,
  type MediaAsset,
  type SyncPushAck,
} from '@clipopo/shared';
import type { LocalStore } from './db/local-store.js';
import type {
  CreateLocalDocumentInput,
  LocalDocument,
  UpdateLocalDocumentPatch,
} from './db/types.js';
import type { MdMirrorService } from './mirror/md-mirror.js';
import type { CasBlobStore } from './storage/cas-blob-store.js';
import type { CloudApiClient } from './sync/cloud-client.js';
import {
  mediaChanges,
  prepareDocumentAssets,
  type MediaMapping,
  type WriteScope,
} from './sync/document-assets.js';
import type { SyncEngine } from './sync/sync-engine.js';

export function mutationSignal(store: LocalStore, cancellation?: AbortSignal): AbortSignal {
  return cancellation
    ? AbortSignal.any([store.workspaceSignal, cancellation])
    : store.workspaceSignal;
}

export interface DocumentWriter {
  create(input: CreateLocalDocumentInput): Promise<LocalDocument>;
  update(
    id: string,
    change: (doc: LocalDocument) => UpdateLocalDocumentPatch | null,
  ): Promise<LocalDocument | null>;
}

type SaveResult = LocalDocument | { conflict: LocalDocument };
type BodyInput = Pick<UpdateLocalDocumentPatch, 'title' | 'contentMd'> & {
  baseVersion: number;
  forceOverwrite?: boolean;
};

function valueOf<T>(result: Result<T>): T {
  if (!result.ok) throw toAppException(result.error);
  return result.value;
}

function requireSaved(result: SaveResult): LocalDocument {
  if ('conflict' in result) throwAppError('CONFLICT', '文档已从其他设备更新，请查看最新版本后重试');
  return result;
}

export class DocumentMutations implements DocumentWriter {
  constructor(
    private readonly store: LocalStore,
    private readonly cloud: CloudApiClient,
    private readonly cas: CasBlobStore,
    private readonly sync: Pick<SyncEngine, 'refreshAfterWrite'>,
    private readonly mirror: Pick<MdMirrorService, 'syncDocument'>,
    private readonly logger: LoggerPort,
  ) {}

  private scope(): WriteScope {
    return { session: this.store.requireAuthSession(), signal: this.store.workspaceSignal };
  }

  private current(id: string): LocalDocument {
    const doc = this.store.getCloudDocument(id);
    if (!doc) throwAppError('NOT_FOUND', '找不到云端文档');
    if (doc.deletedAt) throwAppError('CONFLICT', '文档已删除，请先从回收站恢复');
    return doc;
  }

  private async refresh(
    scope: WriteScope,
    ack: SyncPushAck,
    mappings: MediaMapping[] = [],
  ): Promise<LocalDocument> {
    scope.signal.throwIfAborted();
    const doc = await this.sync.refreshAfterWrite(scope.session, ack);
    scope.signal.throwIfAborted();
    if (!mappings.length || doc.deletedAt) return doc;
    for (const { id, sourceUrl, hash } of mappings) {
      if (doc.mediaManifest.some((asset) => asset.id === id && asset.sourceUrl === sourceUrl))
        this.store.rememberLocalMedia(doc.id, id, sourceUrl, hash);
    }
    const local = this.store.getDocument(doc.id)!;
    await mirrorCommittedDocument(this.mirror, local, this.logger);
    scope.signal.throwIfAborted();
    return local;
  }

  private async push(
    scope: WriteScope,
    input: CreateLocalDocumentInput & { id: string },
    baseVersion: number,
    options: { deleted?: boolean; forceOverwrite?: boolean } = {},
  ): Promise<SaveResult> {
    const { session, signal } = scope;
    const { id, kind, title, contentMd, folderPath, sourceUrl, author, publishedAt, clipRule } =
      input;
    const { manifest, hashes, mappings } = options.deleted
      ? {
          manifest: [...(input.mediaManifest ?? [])],
          hashes: [...(input.assetHashes ?? [])],
          mappings: [],
        }
      : await prepareDocumentAssets(
          this.cloud,
          this.cas,
          scope,
          input.mediaManifest ?? [],
          contentMd,
          input.assetHashes,
        );
    const doc: SyncPushDoc = {
      id,
      kind,
      title,
      contentMd,
      folderPath,
      sourceUrl,
      author,
      publishedAt,
      clipRule,
      tags: [...(input.tags ?? [])],
      wordCount: input.wordCount ?? contentMd.replace(/\s+/g, '').length,
      mediaManifest: manifest,
      assetHashes: hashes,
      baseVersion,
      deleted: options.deleted ?? false,
      forceOverwrite: options.forceOverwrite,
    };
    signal.throwIfAborted();
    const response = valueOf(
      await this.cloud.pushSync(session, { deviceId: session.device.id, docs: [doc] }),
    );
    signal.throwIfAborted();
    const rejected = response.rejected[0];
    if (rejected) {
      if (rejected.reason === 'DOCUMENT_DELETED')
        throwAppError('CONFLICT', '文档已删除，请先从回收站恢复');
      throwAppError(
        rejected.reason === 'INTERNAL_ERROR' ? 'INTERNAL_ERROR' : 'CONFLICT',
        rejected.message,
      );
    }
    const serverDoc = response.conflicts[0]?.serverDoc;
    if (serverDoc) {
      if (serverDoc.id !== id) throwAppError('INTERNAL_ERROR', '服务器返回的冲突文档不匹配');
      const { doc, applied } = this.store.applyRemoteDocument(serverDoc, session.user.id);
      if (applied) await mirrorCommittedDocument(this.mirror, doc, this.logger);
      signal.throwIfAborted();
      return { conflict: doc };
    }
    const ack = response.synced.find((item) => item.id === id);
    if (!ack) throwAppError('INTERNAL_ERROR', '服务器未确认文档保存结果');
    const saved = await this.refresh(scope, ack, mappings);
    // A second device may already have edited the acknowledged body before our pull.
    if (
      baseVersion > 0 &&
      !options.deleted &&
      saved.syncSeq !== ack.syncSeq &&
      (saved.title !== title || saved.contentMd !== contentMd)
    )
      return { conflict: saved };
    return saved;
  }

  async create(input: CreateLocalDocumentInput): Promise<LocalDocument> {
    return requireSaved(await this.push(this.scope(), { ...input, id: randomUUID() }, 0));
  }

  async createNote(input: {
    title: string;
    contentMd: string;
    folderPath?: string | null;
    tags: string[];
    copyFromId?: string;
  }) {
    const source = input.copyFromId ? this.current(input.copyFromId) : null;
    return this.create({
      kind: 'note',
      title: input.title,
      contentMd: input.contentMd,
      tags: input.tags,
      folderPath: input.folderPath === undefined ? source?.folderPath : input.folderPath,
      mediaManifest: source?.mediaManifest,
    });
  }

  saveBody(id: string, input: BodyInput): Promise<SaveResult> {
    const scope = this.scope();
    const current = this.current(id);
    const contentMd = input.contentMd ?? current.contentMd;
    return this.push(
      scope,
      {
        ...current,
        title: input.title ?? current.title,
        contentMd,
        wordCount: contentMd.replace(/\s+/g, '').length,
        assetHashes: undefined,
      },
      input.baseVersion,
      { forceOverwrite: input.forceOverwrite },
    );
  }

  async changeMetadata(id: string, patch: PatchDocumentMetadataRequest) {
    const scope = this.scope();
    this.current(id);
    const { ack } = valueOf(await this.cloud.patchMetadata(scope.session, id, patch));
    return this.refresh(scope, ack);
  }

  async remove(id: string) {
    const scope = this.scope();
    const doc = this.current(id);
    return requireSaved(await this.push(scope, doc, doc.baseVersion, { deleted: true }));
  }

  async restore(id: string) {
    const scope = this.scope();
    const { restored } = valueOf(await this.cloud.restore(scope.session, id));
    if (!restored[0]) throwAppError('NOT_FOUND', '该文档已过回收站保留期或已不存在');
    return this.refresh(scope, restored[0]);
  }

  async rollback(id: string) {
    const scope = this.scope();
    this.current(id);
    const { ack } = valueOf(await this.cloud.rollback(scope.session, id));
    return this.refresh(scope, ack);
  }

  async update(id: string, change: (doc: LocalDocument) => UpdateLocalDocumentPatch | null) {
    const scope = this.scope();
    const current = this.current(id);
    const local = this.store.getDocument(id)!;
    const patch = change(local);
    if (!patch) return null;
    if (patch.contentMd === undefined && patch.title === undefined && patch.mediaManifest) {
      return this.updateMedia(scope, local, patch.mediaManifest);
    }
    const merged = { ...current, ...patch };
    return requireSaved(
      await this.push(
        scope,
        {
          ...merged,
          wordCount: patch.wordCount ?? merged.contentMd.replace(/\s+/g, '').length,
          assetHashes: patch.assetHashes,
        },
        current.baseVersion,
        current.kind === 'video_note' && patch.contentMd !== undefined
          ? { forceOverwrite: true }
          : {},
      ),
    );
  }

  private async updateMedia(
    scope: WriteScope,
    doc: LocalDocument,
    manifest: readonly MediaAsset[],
  ) {
    const cloud = this.current(doc.id);
    const previous = new Map(doc.mediaManifest.map((asset) => [asset.id, asset]));
    const changed = manifest.filter((asset) => previous.get(asset.id) !== asset);
    if (!changed.length) return doc;
    const prepared = await prepareDocumentAssets(this.cloud, this.cas, scope, changed, '');
    const items = prepared.manifest.map((asset) => {
      const before = cloud.mediaManifest.find((a) => a.id === asset.id);
      if (!before) throwAppError('CONFLICT', '原媒体已移除');
      if (before.blobHash && prepared.mappings.some((m) => m.id === asset.id))
        throwAppError('CONFLICT', '不能用仅保存在本机的大文件替换云端原片，请先单独移除原片');
      if (
        before.blobHash &&
        before.blobHash !== asset.blobHash &&
        !prepared.mappings.some((m) => m.id === asset.id)
      )
        prepared.mappings.push({ id: asset.id, sourceUrl: asset.sourceUrl, hash: null });
      return mediaChanges(before, asset);
    });
    const { ack } = valueOf(await this.cloud.patchMedia(scope.session, doc.id, { items }));
    return this.refresh(scope, ack, prepared.mappings);
  }
}
