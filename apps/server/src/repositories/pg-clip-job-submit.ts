import { randomUUID } from 'node:crypto';
import {
  classifyClipUrl,
  isDesktopPlatform,
  throwAppError,
  type DevicePlatform,
  type SubmitClipJob,
  type SubmitClipJobResult,
} from '@clipopo/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { jobWithCredits } from '../credits/ledger.js';
import type { ServerDb } from '../db/client.js';
import { clipJobs, devices, documents } from '../db/schema.js';
import { canonicalizeClipUrl } from '../jobs/url-canonicalizer.js';
import { reapExpiredLeases, toClipJobDto } from './pg-clip-job-helpers.js';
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

    if (input.overwriteDocId) {
      const targetDoc = (
        await tx
          .select({ id: documents.id, deletedAt: documents.deletedAt })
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
    } else if (!input.saveAsNew) {
      const bookmark = await findBookmark(tx, userId, canonicalUrl);
      if (bookmark) return { code: 'DUPLICATE_BOOKMARK', docId: bookmark.id };
    }

    const activeJob = await tx.query.clipJobs.findFirst({
      ...jobWithCredits,
      where: and(
        eq(clipJobs.userId, userId),
        inArray(clipJobs.status, [...ACTIVE_STATUSES]),
        input.overwriteDocId
          ? eq(clipJobs.overwriteDocId, input.overwriteDocId)
          : and(isNull(clipJobs.overwriteDocId), eq(clipJobs.canonicalUrl, canonicalUrl)),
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
        overwriteDocId: input.overwriteDocId ?? null,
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
    return { code: 'ACCEPTED', job: toClipJobDto(created) };
  });
}
