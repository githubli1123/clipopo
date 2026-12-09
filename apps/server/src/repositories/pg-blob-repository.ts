import { and, eq, inArray } from 'drizzle-orm';
import type { ServerDb } from '../db/client.js';
import { blobs } from '../db/schema.js';
import type { BlobRepository, StoredBlobMeta } from './types.js';

export class PgBlobRepository implements BlobRepository {
  constructor(private readonly db: ServerDb) {}

  async findExistingHashes(userId: string, hashes: readonly string[]): Promise<string[]> {
    if (hashes.length === 0) {
      return [];
    }
    const rows = await this.db
      .select({ hash: blobs.hash })
      .from(blobs)
      .where(and(eq(blobs.userId, userId), inArray(blobs.hash, [...hashes])));
    return rows.map((r) => r.hash);
  }

  async getBlob(userId: string, hash: string): Promise<StoredBlobMeta | null> {
    const rows = await this.db
      .select()
      .from(blobs)
      .where(and(eq(blobs.userId, userId), eq(blobs.hash, hash)))
      .limit(1);
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      userId: row.userId,
      hash: row.hash,
      byteSize: row.byteSize,
      mimeType: row.mimeType,
      storageKey: row.storageKey,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async upsertBlob(input: {
    userId: string;
    hash: string;
    byteSize: number;
    mimeType: string;
    storageKey: string;
  }): Promise<StoredBlobMeta> {
    await this.db
      .insert(blobs)
      .values({
        userId: input.userId,
        hash: input.hash,
        byteSize: input.byteSize,
        mimeType: input.mimeType,
        storageKey: input.storageKey,
      })
      .onConflictDoNothing({ target: [blobs.userId, blobs.hash] });

    const existing = await this.getBlob(input.userId, input.hash);
    if (!existing) {
      throw new Error(`Failed to persist blob metadata for ${input.hash}`);
    }
    return existing;
  }
}
