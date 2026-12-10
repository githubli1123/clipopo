import {
  createAppError,
  type CloudDocument,
  type DeviceInfo,
  type SyncConflict,
  type SyncPullResponse,
  type SyncPushAck,
  type SyncPushDoc,
  type SyncRevokeAck,
  type SyncRevokeItem,
  type UserProfile,
} from '@clipopo/shared';
import type {
  AuthRepository,
  BlobRepository,
  DocumentRepository,
  ServerRepositories,
  StoredBlobMeta,
  StoredUser,
} from './types.js';

export function createMemoryRepositories(): ServerRepositories {
  const usersById = new Map<string, StoredUser>();
  const usersByEmail = new Map<string, StoredUser>();
  const devicesById = new Map<string, DeviceInfo>();
  const docsByKey = new Map<string, CloudDocument>();
  const blobsByKey = new Map<string, StoredBlobMeta>();
  let nextSeq = 1;

  const auth: AuthRepository = {
    findUserByEmail(email) {
      return Promise.resolve(usersByEmail.get(email) ?? null);
    },
    findUserById(id) {
      return Promise.resolve(usersById.get(id) ?? null);
    },
    createUserWithDevice(input) {
      const now = new Date().toISOString();
      const stored: StoredUser = {
        id: input.userId,
        email: input.email,
        passwordHash: input.passwordHash,
        createdAt: now,
      };
      usersById.set(stored.id, stored);
      usersByEmail.set(stored.email, stored);

      const device: DeviceInfo = {
        id: input.deviceId,
        userId: input.userId,
        name: input.deviceName,
        platform: input.platform,
        lastSeenAt: now,
        createdAt: now,
      };
      devicesById.set(device.id, device);

      const user: UserProfile = {
        id: stored.id,
        email: stored.email,
        createdAt: stored.createdAt,
      };
      return Promise.resolve({ user, device });
    },
    upsertDevice(input) {
      const now = new Date().toISOString();
      const existing = devicesById.get(input.deviceId);
      if (existing && existing.userId === input.userId) {
        const updated: DeviceInfo = {
          ...existing,
          name: input.deviceName,
          platform: input.platform,
          lastSeenAt: now,
        };
        devicesById.set(updated.id, updated);
        return Promise.resolve(updated);
      }

      const created: DeviceInfo = {
        id: input.deviceId,
        userId: input.userId,
        name: input.deviceName,
        platform: input.platform,
        lastSeenAt: now,
        createdAt: now,
      };
      devicesById.set(created.id, created);
      return Promise.resolve(created);
    },
    touchDevice(userId, deviceId) {
      const existing = devicesById.get(deviceId);
      if (existing && existing.userId === userId) {
        devicesById.set(deviceId, { ...existing, lastSeenAt: new Date().toISOString() });
      }
      return Promise.resolve();
    },
  };

  const documents: DocumentRepository = {
    pushDoc(userId, doc: SyncPushDoc) {
      const key = `${userId}:${doc.id}`;
      const existing = docsByKey.get(key);
      const now = new Date().toISOString();
      const deletedAt = doc.deleted ? now : null;

      if (!existing) {
        if (doc.baseVersion !== 0) {
          throw Object.assign(
            new Error(`Document ${doc.id} not found for baseVersion ${doc.baseVersion}`),
            createAppError('NOT_FOUND', `Document ${doc.id} not found`, { retryable: false }),
          );
        }
        const seq = nextSeq++;
        const created: CloudDocument = {
          id: doc.id,
          userId,
          kind: doc.kind,
          title: doc.title,
          contentMd: doc.contentMd,
          tags: [...doc.tags],
          sourceUrl: doc.sourceUrl ?? null,
          author: doc.author ?? null,
          publishedAt: doc.publishedAt ?? null,
          clipRule: doc.clipRule ?? null,
          wordCount: doc.wordCount,
          assetHashes: [...doc.assetHashes],
          version: 1,
          syncSeq: seq,
          createdAt: now,
          updatedAt: now,
          deletedAt,
        };
        docsByKey.set(key, created);
        const ack: SyncPushAck = { id: created.id, version: 1, syncSeq: seq, updatedAt: now };
        return Promise.resolve({ kind: 'synced' as const, ack });
      }

      if (existing.version !== doc.baseVersion) {
        const conflict: SyncConflict = {
          id: doc.id,
          reason: 'VERSION_MISMATCH',
          serverDoc: existing,
        };
        return Promise.resolve({ kind: 'conflict' as const, conflict });
      }

      const seq = nextSeq++;
      const nextVersion = existing.version + 1;
      const updated: CloudDocument = {
        ...existing,
        kind: doc.kind,
        title: doc.title,
        contentMd: doc.contentMd,
        tags: [...doc.tags],
        sourceUrl: doc.sourceUrl ?? null,
        author: doc.author ?? null,
        publishedAt: doc.publishedAt ?? null,
        clipRule: doc.clipRule ?? null,
        wordCount: doc.wordCount,
        assetHashes: [...doc.assetHashes],
        version: nextVersion,
        syncSeq: seq,
        updatedAt: now,
        deletedAt,
      };
      docsByKey.set(key, updated);
      const ack: SyncPushAck = {
        id: updated.id,
        version: nextVersion,
        syncSeq: seq,
        updatedAt: now,
      };
      return Promise.resolve({ kind: 'synced' as const, ack });
    },

    revokeDoc(userId, item: SyncRevokeItem) {
      const key = `${userId}:${item.id}`;
      const existing = docsByKey.get(key);
      const now = new Date().toISOString();
      if (!existing) {
        const ack: SyncRevokeAck = { id: item.id, syncSeq: 0, deletedAt: now };
        return Promise.resolve(ack);
      }
      if (existing.deletedAt !== null) {
        const ack: SyncRevokeAck = {
          id: existing.id,
          syncSeq: existing.syncSeq,
          deletedAt: existing.deletedAt,
        };
        return Promise.resolve(ack);
      }
      const seq = nextSeq++;
      const updated: CloudDocument = {
        ...existing,
        version: existing.version + 1,
        syncSeq: seq,
        updatedAt: now,
        deletedAt: now,
      };
      docsByKey.set(key, updated);
      const ack: SyncRevokeAck = { id: updated.id, syncSeq: seq, deletedAt: now };
      return Promise.resolve(ack);
    },

    pullSince(userId, cursor, limit): Promise<SyncPullResponse> {
      const matched = Array.from(docsByKey.values())
        .filter((d) => d.userId === userId && d.syncSeq > cursor)
        .sort((a, b) => a.syncSeq - b.syncSeq);

      const hasMore = matched.length > limit;
      const docs = hasMore ? matched.slice(0, limit) : matched;
      const last = docs[docs.length - 1];
      const nextCursor = last ? last.syncSeq : cursor;
      return Promise.resolve({ docs, nextCursor, hasMore });
    },
  };

  const blobs: BlobRepository = {
    findExistingHashes(userId, hashes) {
      const found: string[] = [];
      for (const h of hashes) {
        if (blobsByKey.has(`${userId}:${h}`)) {
          found.push(h);
        }
      }
      return Promise.resolve(found);
    },

    getBlob(userId, hash) {
      return Promise.resolve(blobsByKey.get(`${userId}:${hash}`) ?? null);
    },

    upsertBlob(input) {
      const key = `${input.userId}:${input.hash}`;
      const existing = blobsByKey.get(key);
      if (existing) {
        return Promise.resolve(existing);
      }
      const created: StoredBlobMeta = {
        ...input,
        createdAt: new Date().toISOString(),
      };
      blobsByKey.set(key, created);
      return Promise.resolve(created);
    },
  };

  return { auth, documents, blobs };
}
