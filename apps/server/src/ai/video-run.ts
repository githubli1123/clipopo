import { createHash } from 'node:crypto';
import { VideoAnalysisInputSchema, throwAppError, type VideoAnalysisInput } from '@clipopo/shared';
import { and, eq } from 'drizzle-orm';
import { clipJobCheckpoints, clipJobs, documents } from '../db/schema.js';
import type { DbTransaction } from '../repositories/pg-document-helpers.js';

export interface AnalysisRun {
  jobId: string;
  userId: string;
  revision: Date;
  input: VideoAnalysisInput;
  maxCredits: number;
}

export async function analysisDocument(
  tx: DbTransaction,
  userId: string,
  input: VideoAnalysisInput,
) {
  const doc = await tx.query.documents.findFirst({
    where: and(eq(documents.userId, userId), eq(documents.id, input.docId)),
  });
  const media = doc?.mediaManifest.find((m) => m.id === input.mediaId);
  if (
    !doc ||
    doc.deletedAt ||
    !media ||
    !['video', 'embed', 'audio'].includes(media.kind) ||
    media.role === 'decorative'
  )
    throwAppError('NOT_FOUND', '找不到可分析的视频或音频。');
  if (
    (media.blobHash && media.blobHash !== input.sourceHash) ||
    ((media.durationSec ?? 0) > 7200 && !input.longConfirmed)
  )
    throwAppError('CONFLICT', '原片已变化或长视频尚未确认。');
  return { doc, media };
}

// Parse again to keep the property order stable when the input comes back from jsonb.
export function analysisId(userId: string, sourceUrl: string, input: VideoAnalysisInput) {
  const identity = {
    ...VideoAnalysisInputSchema.parse(input),
    baseVersion: undefined,
    longConfirmed: undefined,
  };
  return (
    'analysis-' +
    createHash('sha256')
      .update(JSON.stringify([userId, sourceUrl, identity]))
      .digest('hex')
  );
}

// The job row serializes plan changes. Read the revision only after obtaining that lock.
export async function currentRun(tx: DbTransaction, run: AnalysisRun) {
  const [row] = await tx
    .select({ revision: clipJobCheckpoints.updatedAt })
    .from(clipJobCheckpoints)
    .where(
      and(
        eq(clipJobCheckpoints.jobId, run.jobId),
        eq(clipJobCheckpoints.stepKey, 'video_analysis'),
      ),
    );
  return row?.revision.getTime() === run.revision.getTime();
}

export async function lockQueuedRun(tx: DbTransaction, run: AnalysisRun) {
  const [job] = await tx
    .select({ status: clipJobs.status, docId: clipJobs.docId })
    .from(clipJobs)
    .where(and(eq(clipJobs.id, run.jobId), eq(clipJobs.userId, run.userId)))
    .for('update');
  if (job?.status !== 'queued' || !(await currentRun(tx, run))) return;
  return job;
}

// A local-only file and a cloud file removed since confirmation can have the same input hash.
export async function verifiedSource(tx: DbTransaction, run: AnalysisRun) {
  const { doc, media } = await analysisDocument(tx, run.userId, run.input);
  const [row] = await tx
    .select({ checkpoint: clipJobCheckpoints.checkpoint })
    .from(clipJobCheckpoints)
    .where(
      and(
        eq(clipJobCheckpoints.jobId, run.jobId),
        eq(clipJobCheckpoints.stepKey, 'media_manifest'),
      ),
    );
  const source =
    row?.checkpoint.stepName === 'media_manifest' ? row.checkpoint.mediaManifest[0] : null;
  if (
    !source ||
    source.id !== media.id ||
    source.sourceUrl !== media.sourceUrl ||
    source.kind !== media.kind ||
    (source.blobHash ?? null) !== (media.blobHash ?? null)
  )
    throwAppError('CONFLICT', '原片或视频来源已变化，请重新确认。');
  return { doc, media };
}
