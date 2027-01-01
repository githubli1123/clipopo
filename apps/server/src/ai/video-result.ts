import { randomUUID } from 'node:crypto';
import {
  collectDocumentAssetHashes,
  type JobAiResponse,
  type MediaAsset,
  type VideoAnalysisInput,
} from '@clipopo/shared';
import { and, eq } from 'drizzle-orm';
import type { ServerDb } from '../db/client.js';
import { clipJobs, documents } from '../db/schema.js';
import {
  allocateUserSyncSeq,
  lockUserRow,
  toBodySnapshot,
  type DocumentRow,
  type DbTransaction,
} from '../repositories/pg-document-helpers.js';
import { compose } from './video-content.js';
import { lockQueuedRun, verifiedSource, type AnalysisRun } from './video-run.js';

export async function commitAnalysis(
  db: ServerDb,
  run: AnalysisRun,
  results: JobAiResponse['checkpoint'][],
  now: Date,
) {
  const { jobId, userId, input } = run;
  await db.transaction(async (tx) => {
    await lockUserRow(tx, userId);
    const job = await lockQueuedRun(tx, run);
    if (!job) return;
    const { doc, media } = await verifiedSource(tx, run);
    const append = doc.kind === 'video_note' && doc.version === input.baseVersion;
    await writeResult(tx, { jobId, userId, input, results, doc, media, append, now });
  });
}

export async function writeResult(
  tx: DbTransaction,
  params: {
    jobId: string;
    userId: string;
    input: VideoAnalysisInput;
    results: JobAiResponse['checkpoint'][];
    doc: DocumentRow;
    media: MediaAsset;
    append: boolean;
    now: Date;
  },
) {
  const { jobId, userId, input, results, doc, media, append, now } = params;
  const docId = append ? doc.id : randomUUID();
  const contentMd = compose(input, results, append ? doc.contentMd : '', media);
  const mediaManifest = (append ? doc.mediaManifest : [media]).map((asset) =>
    asset.id === media.id && !asset.durationSec
      ? { ...asset, durationSec: input.durationSec }
      : asset,
  );
  const fields = {
    contentMd,
    wordCount: contentMd.replace(/\s+/g, '').length,
    mediaManifest,
    assetHashes: collectDocumentAssetHashes(
      append ? doc.assetHashes : [],
      contentMd,
      mediaManifest,
    ),
    updatedAt: now,
    syncSeq: await allocateUserSyncSeq(tx, userId),
  };
  if (append) {
    await tx
      .update(documents)
      .set({
        ...fields,
        version: doc.version + 1,
        previousSnapshot: toBodySnapshot(doc, now),
        lastMutationId: null,
      })
      .where(and(eq(documents.userId, userId), eq(documents.id, doc.id)));
  } else {
    await tx.insert(documents).values({
      ...fields,
      id: docId,
      userId,
      kind: 'video_note',
      title: ((media.title || doc.title) + ' · 视频笔记').slice(0, 500),
      folderPath: doc.folderPath,
      tags: doc.tags,
      sourceUrl: doc.sourceUrl,
      createdAt: now,
    });
  }
  await tx
    .update(clipJobs)
    .set({ status: 'completed', docId, updatedAt: now })
    .where(eq(clipJobs.id, jobId));
  return docId;
}
