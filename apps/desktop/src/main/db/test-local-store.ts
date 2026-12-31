import { randomUUID } from 'node:crypto';
import { FolderPathSchema } from '@clipopo/shared';
import { mergeDocumentAssetHashes } from './blob-refs.js';
import { LocalStore } from './local-store.js';
import type {
  CreateLocalDocumentInput,
  DesktopAuthSession,
  LocalDocument,
  UpdateLocalDocumentPatch,
} from './types.js';

function user(id: string): DesktopAuthSession {
  const date = '2026-12-10T00:00:00.000Z';
  return {
    serverUrl: 'https://sync.example.com',
    accessToken: id,
    user: { id, email: id + '@example.com', createdAt: date },
    device: {
      id: 'laptop',
      userId: id,
      name: 'Laptop',
      platform: 'desktop_mac',
      lastSeenAt: date,
      createdAt: date,
    },
  };
}

// Simulate server responses for isolated file, editor and media tests.
export class TestLocalStore extends LocalStore {
  constructor(path: string) {
    super(path);
    if (!this.getAuthSession()) this.setAuthSession(user('fixture'));
  }

  createDocument(input: CreateLocalDocumentInput): LocalDocument {
    const now = new Date().toISOString();
    const mediaManifest = input.mediaManifest ?? [];
    const { doc } = this.applyRemoteDocument({
      id: input.id ?? randomUUID(),
      userId: this.requireAuthSession().user.id,
      kind: input.kind,
      title: input.title,
      contentMd: input.contentMd,
      folderPath: input.folderPath ? FolderPathSchema.parse(input.folderPath) : null,
      tags: [...(input.tags ?? [])],
      sourceUrl: input.sourceUrl ?? null,
      author: input.author ?? null,
      publishedAt: input.publishedAt ?? null,
      clipRule: input.clipRule ?? null,
      wordCount: input.wordCount ?? input.contentMd.replace(/\s+/g, '').length,
      assetHashes: [...mergeDocumentAssetHashes(input.assetHashes, input.contentMd, mediaManifest)],
      mediaManifest: [...mediaManifest],
      version: 1,
      syncSeq: 1,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
    return doc;
  }

  updateDocument(id: string, patch: UpdateLocalDocumentPatch): LocalDocument | null {
    const existing = this.getCloudDocument(id);
    if (!existing) return null;
    const next = { ...existing, ...patch };
    const hashes =
      patch.assetHashes ??
      (patch.contentMd !== undefined || patch.mediaManifest !== undefined
        ? mergeDocumentAssetHashes(undefined, next.contentMd, next.mediaManifest)
        : existing.assetHashes);
    return this.applyRemoteDocument({
      ...next,
      userId: existing.ownerUserId,
      version: existing.baseVersion + 1,
      syncSeq: existing.syncSeq + 1,
      tags: [...next.tags],
      assetHashes: [...hashes],
      mediaManifest: [...next.mediaManifest],
      updatedAt: new Date().toISOString(),
    }).doc;
  }

  updateDocumentAtomic(
    id: string,
    updater: (latest: LocalDocument) => UpdateLocalDocumentPatch | null,
  ): LocalDocument | null {
    const latest = this.getDocument(id);
    if (!latest || latest.deletedAt) return null;
    const patch = updater(latest);
    return patch ? this.updateDocument(id, patch) : latest;
  }

  softDeleteDocument(id: string, deletedAt = new Date().toISOString()): LocalDocument | null {
    const existing = this.getCloudDocument(id);
    if (!existing) return null;
    return this.applyRemoteDocument({
      ...existing,
      deletedAt,
      userId: existing.ownerUserId,
      version: existing.baseVersion + 1,
      syncSeq: existing.syncSeq + 1,
      tags: [...existing.tags],
      assetHashes: [...existing.assetHashes],
      mediaManifest: [...existing.mediaManifest],
      updatedAt: deletedAt,
    }).doc;
  }
}
