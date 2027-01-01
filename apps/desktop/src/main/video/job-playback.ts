import {
  BlobHashHexSchema,
  MAX_CLOUD_BLOB_BYTES,
  MediaAssetSchema,
  VideoCaptureSchema,
  type ClipJobDto,
} from '@clipopo/shared';
import { z } from 'zod';
import { CAPTURE_SOURCE_PREFIX } from '../db/local-media.js';
import type { LocalStore } from '../db/local-store.js';
import type { DesktopAuthSession } from '../db/types.js';
import { workspaceKey } from '../db/workspace.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { ClipJobAccount } from '../sync/clip-jobs-client.js';

const sourceSchema = MediaAssetSchema.pick({ id: true, sourceUrl: true, kind: true }).extend({
  hash: BlobHashHexSchema,
});
const analysisSchema = sourceSchema.extend({ docId: z.string().min(1) });
const captureSchema = sourceSchema.extend({
  targetDocId: z.string().min(1).nullable(),
  minVersion: z.int().positive(),
  durationSec: VideoCaptureSchema.shape.durationSec,
  posterBlobHash: VideoCaptureSchema.shape.posterBlobHash,
  frameHashes: z.array(BlobHashHexSchema).max(8),
});
export type AnalysisSource = z.infer<typeof analysisSchema>;
export type PlaybackSource = AnalysisSource | z.infer<typeof captureSchema>;

function key(account: ClipJobAccount, job: ClipJobDto) {
  return workspaceKey(
    (job.analysis ? 'analysis-source:' : CAPTURE_SOURCE_PREFIX) + job.id,
    account.session,
  );
}

export function releasedMediaKey(session: DesktopAuthSession, docId: string, mediaId: string) {
  return workspaceKey('released-video:' + JSON.stringify([docId, mediaId]), session);
}

// Only keep a reference to the input while its server job is outstanding. The
// workspace-scoped entry lets the first poll after a restart finish the handoff.
export class VideoPlayback {
  constructor(
    private readonly store: LocalStore,
    private readonly cas: Pick<CasBlobStore, 'getBlobSize'>,
  ) {}

  remember(account: ClipJobAccount, job: ClipJobDto, source?: PlaybackSource) {
    if (!source) return;
    const analysis = 'docId' in source;
    if (
      job.pool !== 'video' ||
      job.userId !== account.session.user.id ||
      !!job.analysis !== analysis ||
      job.status === 'failed' ||
      job.status === 'canceled'
    )
      return;
    account.signal.throwIfAborted();
    this.store.setKv(key(account, job), JSON.stringify(source));
  }

  pending(account: ClipJobAccount, job: ClipJobDto) {
    if (job.pool !== 'video' || job.userId !== account.session.user.id) return;
    const raw = this.store.getKv(key(account, job));
    if (!raw) return;
    if (job.analysis) return analysisSchema.parse(JSON.parse(raw));
    const source = captureSchema.parse(JSON.parse(raw));
    if (
      source.sourceUrl !== job.url ||
      (job.status === 'completed' && source.targetDocId && job.docId !== source.targetDocId)
    ) {
      this.forget(account, job);
      return;
    }
    return source;
  }

  forget(account: ClipJobAccount, job: ClipJobDto) {
    if (job.pool === 'video' && job.userId === account.session.user.id)
      this.store.deleteKv(key(account, job));
  }

  async link(account: ClipJobAccount, resultId: string, source?: PlaybackSource) {
    if (!source || ('docId' in source && resultId === source.docId)) return;
    const size = await this.cas.getBlobSize(source.hash);
    account.signal.throwIfAborted();
    if (!size) return;
    const { id, kind, hash, sourceUrl } = source;
    const result = this.store.getDocument(resultId);
    const output = result?.mediaManifest[0];
    if (
      !result ||
      result.deletedAt ||
      result.ownerUserId !== account.session.user.id ||
      result.kind !== 'video_note' ||
      result.mediaManifest.length !== 1 ||
      !result.contentMd.includes('(media://' + id + ')') ||
      !output ||
      output.id !== id ||
      output.kind !== kind ||
      output.role === 'decorative' ||
      output.sourceUrl !== sourceUrl ||
      output.blobHash ||
      this.store.getKv(releasedMediaKey(account.session, resultId, id)) === hash
    )
      return;
    if ('docId' in source) {
      const original = this.store.getDocument(source.docId);
      const input = original?.mediaManifest.find((m) => m.id === id);
      if (
        !original ||
        original.deletedAt ||
        original.ownerUserId !== result.ownerUserId ||
        original.sourceUrl !== result.sourceUrl ||
        !input ||
        input.kind !== kind ||
        input.role === 'decorative' ||
        input.blobHash !== hash ||
        input.sourceUrl !== sourceUrl ||
        this.store.getCloudDocument(source.docId)?.mediaManifest.find((m) => m.id === id)?.blobHash
      )
        return;
    } else if (
      size <= MAX_CLOUD_BLOB_BYTES ||
      this.store.getBlobMeta(hash)?.byteSize !== size ||
      result.sourceUrl !== sourceUrl ||
      output.status !== 'remote_only' ||
      output.durationSec !== source.durationSec ||
      (output.posterBlobHash ?? null) !== source.posterBlobHash ||
      source.frameHashes.some((frame) => !result.assetHashes.includes(frame))
    )
      return;
    this.store.rememberLocalMedia(resultId, id, sourceUrl, hash);
  }
}
