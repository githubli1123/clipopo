import { randomUUID } from 'node:crypto';
import {
  checkpointStepKey,
  throwAppError,
  type AppErrorCode,
  type CleanResult,
  type ClipJobCheckpoint,
  type ClipJobDto,
  type CompleteClipJobRequest,
} from '@clipopo/shared';
import { and, eq } from 'drizzle-orm';
import type { ServerDb } from '../db/client.js';
import { clipJobCheckpoints, clipJobs, documents } from '../db/schema.js';
import {
  applyArticleMediaCompletion,
  assertActiveLease,
  toClipJobDto,
} from './pg-clip-job-helpers.js';
import {
  allocateUserSyncSeq,
  findVerifiedCloudBlobHashes,
  lockUserRow,
  toBodySnapshot,
} from './pg-document-helpers.js';
import type { RunnerClaimCaller } from './types.js';

export async function recordJobSnapshotAndClean(
  db: ServerDb,
  params: {
    readonly jobId: string;
    readonly caller: RunnerClaimCaller;
    readonly leaseId: string;
    readonly snapshotStorageKey: string;
    readonly finalUrl: string;
    readonly cleanResult: CleanResult;
    readonly now: Date;
  },
): Promise<{ readonly job: ClipJobDto; readonly ok: boolean; readonly message?: string }> {
  const { jobId, caller, leaseId, snapshotStorageKey, cleanResult, now } = params;
  return db.transaction(async (tx) => {
    const row = (
      await tx.select().from(clipJobs).where(eq(clipJobs.id, jobId)).for('update').limit(1)
    )[0];
    const active = assertActiveLease(row, caller, leaseId, now);

    const snapshotCp: ClipJobCheckpoint = {
      jobId: active.id,
      stepName: 'html_snapshot',
      htmlSnapshotKey: snapshotStorageKey,
    };
    await tx
      .insert(clipJobCheckpoints)
      .values({
        jobId: active.id,
        stepKey: checkpointStepKey(snapshotCp),
        stepName: snapshotCp.stepName,
        mediaId: null,
        checkpoint: snapshotCp,
        storageKey: snapshotStorageKey,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [clipJobCheckpoints.jobId, clipJobCheckpoints.stepKey],
        set: { checkpoint: snapshotCp, storageKey: snapshotStorageKey, updatedAt: now },
      });

    if (cleanResult.status !== 'ok') {
      const errorCode: AppErrorCode =
        cleanResult.status === 'no_rule' ? 'INVALID_INPUT' : 'INTERNAL_ERROR';
      const [failed] = await tx
        .update(clipJobs)
        .set({
          status: 'failed',
          leaseId: null,
          leaseOwnerId: null,
          leaseExpiresAt: null,
          failedStage: 'extracting',
          errorCode,
          errorMessage: cleanResult.message,
          updatedAt: now,
        })
        .where(eq(clipJobs.id, active.id))
        .returning();
      return { job: toClipJobDto(failed!), ok: false, message: cleanResult.message };
    }

    const manifestCp: ClipJobCheckpoint = {
      jobId: active.id,
      stepName: 'media_manifest',
      mediaManifest: cleanResult.media,
    };
    await tx
      .insert(clipJobCheckpoints)
      .values({
        jobId: active.id,
        stepKey: checkpointStepKey(manifestCp),
        stepName: manifestCp.stepName,
        mediaId: null,
        checkpoint: manifestCp,
        storageKey: null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [clipJobCheckpoints.jobId, clipJobCheckpoints.stepKey],
        set: { checkpoint: manifestCp, updatedAt: now },
      });

    const [updated] = await tx
      .update(clipJobs)
      .set({
        status: 'capturing',
        cleanedResult: { ...cleanResult, finalUrl: params.finalUrl },
        updatedAt: now,
      })
      .where(eq(clipJobs.id, active.id))
      .returning();
    return { job: toClipJobDto(updated!), ok: true };
  });
}

export async function completeJobArticleTx(
  db: ServerDb,
  jobId: string,
  caller: RunnerClaimCaller,
  input: CompleteClipJobRequest,
  now: Date,
): Promise<ClipJobDto> {
  return db.transaction(async (tx) => {
    const row = (
      await tx.select().from(clipJobs).where(eq(clipJobs.id, jobId)).for('update').limit(1)
    )[0];
    if (!row) throwAppError('NOT_FOUND', 'Clip job not found', { retryable: false });
    if (caller.kind === 'desktop' && row.userId !== caller.userId) {
      throwAppError('NOT_FOUND', 'Clip job not found', { retryable: false });
    }
    if (row.status === 'completed' && row.docId) {
      return toClipJobDto(row);
    }

    const active = assertActiveLease(row, caller, input.leaseId, now);
    if (!active.cleanedResult) {
      throwAppError('INVALID_INPUT', 'HTML snapshot has not been cleaned yet', {
        retryable: false,
      });
    }

    const candidateHashes: string[] = [];
    for (const patch of input.mediaUpdates) {
      if (patch.blobHash) candidateHashes.push(patch.blobHash);
      if (patch.posterBlobHash) candidateHashes.push(patch.posterBlobHash);
      if (patch.motionBlobHash) candidateHashes.push(patch.motionBlobHash);
    }
    const verified = await findVerifiedCloudBlobHashes(tx, active.userId, candidateHashes);
    const completedMedia = applyArticleMediaCompletion({
      cleaned: active.cleanedResult,
      mediaUpdates: input.mediaUpdates,
      verifiedCloudHashes: verified,
    });

    await lockUserRow(tx, active.userId);
    const sourceUrl = active.cleanedResult.finalUrl ?? active.url;
    const title = active.cleanedResult.doc.title.trim() || new URL(sourceUrl).hostname;
    const wordCount = completedMedia.contentMd.replace(/\s+/g, '').length;
    const targetDocId = active.overwriteDocId ?? active.docId;

    let committedDocId: string;
    if (targetDocId) {
      const existingDoc = (
        await tx
          .select()
          .from(documents)
          .where(and(eq(documents.userId, active.userId), eq(documents.id, targetDocId)))
          .limit(1)
      )[0];
      if (!existingDoc || existingDoc.deletedAt !== null) {
        const [failed] = await tx
          .update(clipJobs)
          .set({
            status: 'failed',
            leaseId: null,
            leaseOwnerId: null,
            leaseExpiresAt: null,
            failedStage: 'committing',
            errorCode: 'NOT_FOUND',
            errorMessage: '原文档已删除，重新采集的内容没有写入。',
            updatedAt: now,
          })
          .where(eq(clipJobs.id, active.id))
          .returning();
        return toClipJobDto(failed!);
      }
      const nextSnapshot =
        existingDoc.clipRule === 'restricted_stub'
          ? existingDoc.previousSnapshot
          : toBodySnapshot(existingDoc, now);
      await tx
        .update(documents)
        .set({
          kind: 'article_clip',
          title,
          contentMd: completedMedia.contentMd,
          sourceUrl,
          author: active.cleanedResult.doc.author ?? null,
          publishedAt: active.cleanedResult.doc.published ?? null,
          clipRule: active.cleanedResult.rule,
          wordCount,
          assetHashes: completedMedia.assetHashes,
          mediaManifest: completedMedia.mediaManifest,
          previousSnapshot: nextSnapshot,
          version: existingDoc.version + 1,
          syncSeq: await allocateUserSyncSeq(tx, active.userId),
          updatedAt: now,
        })
        .where(and(eq(documents.userId, active.userId), eq(documents.id, existingDoc.id)));
      committedDocId = existingDoc.id;
    } else {
      committedDocId = randomUUID();
      await tx.insert(documents).values({
        id: committedDocId,
        userId: active.userId,
        kind: 'article_clip',
        title,
        contentMd: completedMedia.contentMd,
        folderPath: active.folderPath,
        tags: [],
        sourceUrl,
        author: active.cleanedResult.doc.author ?? null,
        publishedAt: active.cleanedResult.doc.published ?? null,
        clipRule: active.cleanedResult.rule,
        wordCount,
        assetHashes: completedMedia.assetHashes,
        mediaManifest: completedMedia.mediaManifest,
        previousSnapshot: null,
        version: 1,
        syncSeq: await allocateUserSyncSeq(tx, active.userId),
        lastMutationId: null,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      });
    }

    const [done] = await tx
      .update(clipJobs)
      .set({
        status: 'completed',
        docId: committedDocId,
        leaseId: null,
        leaseOwnerId: null,
        leaseExpiresAt: null,
        humanTakeover: false,
        degradedReasons: completedMedia.degradedReasons,
        updatedAt: now,
      })
      .where(eq(clipJobs.id, active.id))
      .returning();
    return toClipJobDto(done!);
  });
}
