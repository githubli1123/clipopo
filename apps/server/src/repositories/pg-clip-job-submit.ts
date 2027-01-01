import { randomUUID } from 'node:crypto';
import {
  classifyClipUrl,
  isDesktopPlatform,
  isXiaohongshuPostUrl,
  throwAppError,
  type DevicePlatform,
  type SubmitClipJob,
  type SubmitClipJobResult,
} from '@clipopo/shared';
import { and, asc, notLike, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { jobWithCredits } from '../credits/ledger.js';
import type { ServerDb } from '../db/client.js';
import { clipJobs, devices, documents } from '../db/schema.js';
import { canonicalizeClipUrl } from '../jobs/url-canonicalizer.js';
import { reapExpiredLeases, saveVideoRequest, toClipJobDto } from './pg-clip-job-helpers.js';
import { lockUserRow, type DbTransaction } from './pg-document-helpers.js';

const ACTIVE_STATUSES = [
  'queued',
  'leased',
  'capturing',
  'processing_ai',
  'waiting_human',
] as const;

async function findBookmark(tx: DbTransaction, userId: string, canonicalUrl: string) {
  // The job remembers the submitted link. The document keeps the exact URL after redirects.
  const [path] = canonicalUrl.split('?');
  const candidates = await tx
    .select({ id: documents.id, sourceUrl: documents.sourceUrl, jobId: clipJobs.id })
    .from(documents)
    .leftJoin(
      clipJobs,
      and(
        eq(clipJobs.userId, documents.userId),
        eq(clipJobs.docId, documents.id),
        eq(clipJobs.status, 'completed'),
        notLike(clipJobs.id, 'analysis-%'),
        eq(clipJobs.canonicalUrl, canonicalUrl),
      ),
    )
    .where(
      and(
        eq(documents.userId, userId),
        isNull(documents.deletedAt),
        or(isNull(documents.clipRule), ne(documents.clipRule, 'restricted_stub')),
        or(isNotNull(clipJobs.id), sql`starts_with(${documents.sourceUrl}, ${path})`),
      ),
    )
    .orderBy(desc(documents.syncSeq));
  return candidates.find(
    ({ jobId, sourceUrl }) =>
      jobId !== null ||
      (sourceUrl && URL.canParse(sourceUrl) && canonicalizeClipUrl(sourceUrl) === canonicalUrl),
  );
}

export async function submitClipJobTx(
  db: ServerDb,
  userId: string,
  input: SubmitClipJob,
  now: Date,
): Promise<SubmitClipJobResult> {
  if (input.targetRunner === 'cloud' && input.targetDeviceId) {
    throwAppError('INVALID_INPUT', 'targetDeviceId cannot be combined with targetRunner=cloud', {
      retryable: false,
    });
  }
  const canonicalUrl = canonicalizeClipUrl(input.url);
  const pool = classifyClipUrl(canonicalUrl).kind;
  const videoCandidate = isXiaohongshuPostUrl(canonicalUrl);

  return db.transaction(async (tx) => {
    await lockUserRow(tx, userId);
    await reapExpiredLeases(tx, now, userId);

    if (input.targetDeviceId) {
      const target = (
        await tx
          .select()
          .from(devices)
          .where(and(eq(devices.id, input.targetDeviceId), eq(devices.userId, userId)))
          .for('share')
          .limit(1)
      )[0];
      if (
        !target ||
        !target.runnerEnabled ||
        !isDesktopPlatform(target.platform as DevicePlatform)
      ) {
        throwAppError('INVALID_INPUT', '指定的电脑不存在或已关闭接单，请检查设备设置。', {
          retryable: false,
        });
      }
    }

    let overwriteVersion: number | null = null;
    let stubDocId: string | null = null;
    let activeTarget = and(
      isNull(clipJobs.overwriteDocId),
      eq(clipJobs.canonicalUrl, canonicalUrl),
      input.saveAsNew ? isNull(clipJobs.docId) : undefined,
    );
    if (input.overwriteDocId) {
      const targetDoc = (
        await tx
          .select({
            id: documents.id,
            deletedAt: documents.deletedAt,
            version: documents.version,
            kind: documents.kind,
            clipRule: documents.clipRule,
            sourceUrl: documents.sourceUrl,
          })
          .from(documents)
          .where(and(eq(documents.userId, userId), eq(documents.id, input.overwriteDocId)))
          .limit(1)
      )[0];
      if (!targetDoc) {
        throwAppError('NOT_FOUND', `Document ${input.overwriteDocId} not found for overwrite`, {
          retryable: false,
        });
      }
      if (targetDoc.deletedAt !== null) {
        throwAppError('CONFLICT', 'Cannot overwrite a deleted document; restore it first', {
          retryable: false,
        });
      }
      activeTarget = eq(clipJobs.overwriteDocId, targetDoc.id);
      if (targetDoc.kind === 'article_clip' && targetDoc.clipRule === 'restricted_stub') {
        if (targetDoc.sourceUrl !== canonicalUrl)
          throwAppError('INVALID_INPUT', '只能从原链接重新采集受限网页。');
        // A retry still fills the original stub and must not overwrite a later edit.
        stubDocId = targetDoc.id;
        activeTarget = and(
          eq(clipJobs.canonicalUrl, canonicalUrl),
          isNull(clipJobs.overwriteDocId),
          eq(clipJobs.docId, stubDocId),
        );
      } else if (pool === 'video' || targetDoc.kind === 'video_note') {
        if (
          targetDoc.kind !== 'video_note' ||
          (pool === 'article' && !(videoCandidate && targetDoc.clipRule === 'video:xiaohongshu')) ||
          !targetDoc.sourceUrl ||
          canonicalizeClipUrl(targetDoc.sourceUrl) !== canonicalUrl
        )
          throwAppError('INVALID_INPUT', '只能覆盖同来源的视频笔记。');
        overwriteVersion = targetDoc.version;
      }
    } else if (!input.saveAsNew) {
      const bookmark = await findBookmark(tx, userId, canonicalUrl);
      if (bookmark) return { code: 'DUPLICATE_BOOKMARK', docId: bookmark.id };
    }

    const activeJob = await tx.query.clipJobs.findFirst({
      ...jobWithCredits,
      where: and(
        eq(clipJobs.userId, userId),
        videoCandidate ? undefined : eq(clipJobs.pool, pool),
        inArray(clipJobs.status, [...ACTIVE_STATUSES]),
        notLike(clipJobs.id, 'analysis-%'),
        activeTarget,
      ),
      orderBy: [asc(clipJobs.createdAt), asc(clipJobs.id)],
    });
    if (activeJob) return { code: 'ACCEPTED', job: toClipJobDto(activeJob) };

    const [created] = await tx
      .insert(clipJobs)
      .values({
        id: randomUUID(),
        userId,
        url: input.url,
        canonicalUrl,
        pool,
        targetRunner: input.targetRunner,
        targetDeviceId: input.targetDeviceId ?? null,
        docId: stubDocId,
        overwriteDocId: stubDocId ? null : (input.overwriteDocId ?? null),
        folderPath: input.folderPath ?? null,
        customInstruction: input.customInstruction ?? null,
        status: 'queued',
        failedDeviceIds: [],
        degradedReasons: [],
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!created) throw new Error('Failed to create clip job');
    if (pool === 'video' || overwriteVersion !== null)
      await saveVideoRequest(tx, created.id, overwriteVersion, now);
    return { code: 'ACCEPTED', job: toClipJobDto(created) };
  });
}
