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
import { xiaohongshuMainVideo } from '../jobs/xiaohongshu-video.js';
import {
  applyArticleMediaCompletion,
  assertActiveLease,
  loadJobCheckpoints,
  saveVideoRequest,
  toClipJobDto,
} from './pg-clip-job-helpers.js';
import {
  allocateUserSyncSeq,
  findVerifiedCloudBlobHashes,
  isEmptyRestrictedStub,
  lockUserRow,
  toBodySnapshot,
} from './pg-document-helpers.js';
import { commitVideoCapture } from './pg-video-capture.js';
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

    if (active.pool !== 'article') throwAppError('INVALID_INPUT', '视频任务不接受网页快照。');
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

    const cleaned =
      cleanResult.status === 'ok' ? { ...cleanResult, finalUrl: params.finalUrl } : null;
    // Only video overwrites have a server-created version checkpoint at submission.
    const videoOverwrite =
      active.overwriteDocId &&
      (await loadJobCheckpoints(tx, active.id)).some((cp) => cp.stepName === 'video_request');
    const video =
      (!active.overwriteDocId || videoOverwrite) && xiaohongshuMainVideo(active.url, cleaned);
    if (cleanResult.status !== 'ok' || (videoOverwrite && !video)) {
      const errorCode: AppErrorCode =
        cleanResult.status === 'ok'
          ? 'CONFLICT'
          : cleanResult.status === 'no_rule'
            ? 'INVALID_INPUT'
            : 'INTERNAL_ERROR';
      const message =
        cleanResult.status === 'ok' ? '未确认原帖为独立视频，未覆盖原笔记。' : cleanResult.message;
      const [failed] = await tx
        .update(clipJobs)
        .set({
          status: 'failed',
          leaseId: null,
          leaseOwnerId: null,
          leaseExpiresAt: null,
          failedStage: 'extracting',
          errorCode,
          errorMessage: message,
          humanTakeover: false,
          updatedAt: now,
        })
        .where(eq(clipJobs.id, active.id))
        .returning();
      return { job: toClipJobDto(failed!), ok: false, message };
    }

    if (video && !videoOverwrite) await saveVideoRequest(tx, active.id, null, now);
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
        pool: video ? 'video' : 'article',
        cleanedResult: cleaned,
        updatedAt: now,
      })
      .where(eq(clipJobs.id, active.id))
      .returning();
    return { job: toClipJobDto(updated!), ok: true };
  });
}

export async function completeJobTx(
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
    if (active.pool === 'video') {
      if (input.mediaUpdates.length) throwAppError('INVALID_INPUT', '视频任务不能写入文章媒体。');
      return commitVideoCapture(tx, active, now);
    }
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
      const missing = !existingDoc || existingDoc.deletedAt !== null;
      if (
        missing ||
        existingDoc.kind === 'video_note' ||
        (!active.overwriteDocId && !isEmptyRestrictedStub(existingDoc, active.canonicalUrl))
      ) {
        const [failed] = await tx
          .update(clipJobs)
          .set({
            status: 'failed',
            leaseId: null,
            leaseOwnerId: null,
            leaseExpiresAt: null,
            failedStage: 'committing',
            humanTakeover: false,
            errorCode: missing ? 'NOT_FOUND' : 'CONFLICT',
            errorMessage: missing
              ? '原文档已删除，重新采集的内容没有写入。'
              : '原文档已更新，本次采集没有覆盖已有内容。',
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
