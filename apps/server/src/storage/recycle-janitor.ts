import type { CloudBlobStoragePort } from '@clipopo/core';
import {
  collectDocumentAssetHashes,
  extractBlobHashesFromMediaManifest,
  RECYCLE_BIN_RETENTION_DAYS,
} from '@clipopo/shared';
import { and, eq, inArray, isNotNull, lte, notInArray } from 'drizzle-orm';
import type { ServerDb } from '../db/client.js';
import { blobs, clipJobCheckpoints, clipJobs, documents } from '../db/schema.js';

export interface RecycleBinPurgeResult {
  readonly purgedDocumentCount: number;
  readonly purgedBlobCount: number;
  readonly removedStorageKeys: readonly string[];
}

function addUserRef(map: Map<string, Set<string>>, userId: string, hash: string): void {
  const normalized = hash.toLowerCase();
  let set = map.get(userId);
  if (!set) {
    set = new Set<string>();
    map.set(userId, set);
  }
  set.add(normalized);
}

/**
 * Hard-deletes documents past the 30-day recycle bin retention period and
 * deletes only user blobs unreferenced by:
 * 1. live documents + their 1-version rollback snapshot,
 * 2. non-expired recycle-bin documents + their rollback snapshot,
 * 3. non-terminal clip_jobs cleaned results,
 * 4. checkpoints belonging to non-terminal clip_jobs.
 */
export async function purgeExpiredRecycleBinAndOrphanBlobs(params: {
  readonly db: ServerDb;
  readonly blobStorage: CloudBlobStoragePort;
  readonly now?: Date;
}): Promise<RecycleBinPurgeResult> {
  const now = params.now ?? new Date();
  const cutoff = new Date(now.getTime() - RECYCLE_BIN_RETENTION_DAYS * 86_400_000);

  const { purgedDocumentCount, orphanBlobs } = await params.db.transaction(async (tx) => {
    const expiredDocs = await tx
      .delete(documents)
      .where(and(isNotNull(documents.deletedAt), lte(documents.deletedAt, cutoff)))
      .returning({ userId: documents.userId, id: documents.id });

    if (expiredDocs.length === 0) {
      return {
        purgedDocumentCount: 0,
        orphanBlobs: [] as Array<{ userId: string; hash: string; storageKey: string }>,
      };
    }

    const affectedUsers = [...new Set(expiredDocs.map((row) => row.userId))];
    const referencedByUser = new Map<string, Set<string>>();

    // Sources 1 & 2: all remaining live and non-expired recycle-bin documents + rollback snapshots
    const survivingDocs = await tx
      .select({
        userId: documents.userId,
        contentMd: documents.contentMd,
        assetHashes: documents.assetHashes,
        mediaManifest: documents.mediaManifest,
        previousSnapshot: documents.previousSnapshot,
      })
      .from(documents)
      .where(inArray(documents.userId, affectedUsers));

    for (const doc of survivingDocs) {
      for (const h of collectDocumentAssetHashes(
        doc.assetHashes,
        doc.contentMd,
        doc.mediaManifest,
      )) {
        addUserRef(referencedByUser, doc.userId, h);
      }
      if (doc.previousSnapshot) {
        for (const h of collectDocumentAssetHashes(
          doc.previousSnapshot.assetHashes,
          doc.previousSnapshot.contentMd,
          doc.previousSnapshot.mediaManifest,
        )) {
          addUserRef(referencedByUser, doc.userId, h);
        }
      }
    }

    // Sources 3 & 4: active (non-terminal) clip jobs + their checkpoints
    const activeJobs = await tx
      .select({
        id: clipJobs.id,
        userId: clipJobs.userId,
        cleanedResult: clipJobs.cleanedResult,
      })
      .from(clipJobs)
      .where(
        and(
          inArray(clipJobs.userId, affectedUsers),
          notInArray(clipJobs.status, ['completed', 'failed', 'canceled']),
        ),
      );

    if (activeJobs.length > 0) {
      const userByJobId = new Map(activeJobs.map((j) => [j.id, j.userId]));
      for (const job of activeJobs) {
        if (job.cleanedResult) {
          for (const h of collectDocumentAssetHashes(
            [],
            job.cleanedResult.markdown,
            job.cleanedResult.media,
          )) {
            addUserRef(referencedByUser, job.userId, h);
          }
        }
      }

      const activeCheckpoints = await tx
        .select({
          jobId: clipJobCheckpoints.jobId,
          checkpoint: clipJobCheckpoints.checkpoint,
          storageKey: clipJobCheckpoints.storageKey,
        })
        .from(clipJobCheckpoints)
        .where(
          inArray(
            clipJobCheckpoints.jobId,
            activeJobs.map((j) => j.id),
          ),
        );

      for (const cp of activeCheckpoints) {
        const userId = userByJobId.get(cp.jobId);
        if (!userId) continue;
        if (cp.checkpoint.stepName === 'media_manifest') {
          for (const h of extractBlobHashesFromMediaManifest(cp.checkpoint.mediaManifest)) {
            addUserRef(referencedByUser, userId, h);
          }
        } else if (cp.checkpoint.stepName === 'video_capture') {
          const { blobHash, posterBlobHash, frames } = cp.checkpoint;
          if (blobHash) addUserRef(referencedByUser, userId, blobHash);
          if (posterBlobHash) addUserRef(referencedByUser, userId, posterBlobHash);
          for (const frame of frames) addUserRef(referencedByUser, userId, frame.hash);
        } else if (cp.checkpoint.stepName === 'video_analysis') {
          for (const frame of cp.checkpoint.plan.input.frames)
            addUserRef(referencedByUser, userId, frame.hash);
        } else if (cp.checkpoint.stepName === 'audio') {
          addUserRef(referencedByUser, userId, cp.checkpoint.audioBlobKey);
        } else if (cp.checkpoint.stepName === 'html_snapshot') {
          addUserRef(referencedByUser, userId, cp.checkpoint.htmlSnapshotKey);
        }
        if (cp.storageKey) {
          addUserRef(referencedByUser, userId, cp.storageKey);
        }
      }
    }

    const userBlobs = await tx
      .select({ userId: blobs.userId, hash: blobs.hash, storageKey: blobs.storageKey })
      .from(blobs)
      .where(inArray(blobs.userId, affectedUsers));

    const orphans = userBlobs.filter((b) => {
      const refs = referencedByUser.get(b.userId);
      if (!refs) return true;
      return !refs.has(b.hash.toLowerCase()) && !refs.has(b.storageKey.toLowerCase());
    });

    for (const orphan of orphans) {
      await tx
        .delete(blobs)
        .where(and(eq(blobs.userId, orphan.userId), eq(blobs.hash, orphan.hash)));
    }

    return { purgedDocumentCount: expiredDocs.length, orphanBlobs: orphans };
  });

  const removedStorageKeys: string[] = [];
  for (const orphan of orphanBlobs) {
    const res = await params.blobStorage.remove(orphan.storageKey);
    if (res.ok) {
      removedStorageKeys.push(orphan.storageKey);
    }
  }

  return {
    purgedDocumentCount,
    purgedBlobCount: orphanBlobs.length,
    removedStorageKeys,
  };
}
