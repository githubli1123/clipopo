import { z } from 'zod';
import { MediaAssetSchema } from './clip.js';
import { AppErrorCodeSchema } from './errors.js';
import { HttpUrlSchema } from './primitives.js';
import { VideoTranscriptSegmentSchema } from './video.js';

const Id = z.string().min(1).max(128);
const TargetRunner = z.enum(['auto', 'desktop', 'cloud']);
const Instruction = z.string().trim().min(1);

export const SubmitClipJobSchema = z.strictObject({
  url: HttpUrlSchema,
  targetRunner: TargetRunner.default('auto'),
  customInstruction: Instruction.optional(),
});

export type SubmitClipJob = z.infer<typeof SubmitClipJobSchema>;

export const ClipJobLeaseSchema = z.object({
  jobId: Id,
  leaseId: Id,
  ownerId: Id,
  expiresAt: z.iso.datetime(),
});

export type ClipJobLease = z.infer<typeof ClipJobLeaseSchema>;

const jobFields = {
  id: Id,
  userId: Id,
  url: HttpUrlSchema,
  canonicalUrl: HttpUrlSchema,
  customInstruction: Instruction.nullable(),
  targetRunner: TargetRunner,
  pool: z.enum(['article', 'video']),
  docId: Id.nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
};

export const ClipJobDtoSchema = z.discriminatedUnion('status', [
  z.object({
    ...jobFields,
    status: z.enum(['queued', 'processing_ai', 'waiting_human', 'canceled']),
  }),
  z.object({
    ...jobFields,
    status: z.enum(['leased', 'capturing']),
    lease: ClipJobLeaseSchema.pick({ ownerId: true, expiresAt: true }),
  }),
  z.object({ ...jobFields, status: z.literal('completed'), docId: Id }),
  z.object({ ...jobFields, status: z.literal('failed'), errorCode: AppErrorCodeSchema }),
]);

export type ClipJobDto = z.infer<typeof ClipJobDtoSchema>;
export type ClipJobStatus = ClipJobDto['status'];

export const SubmitClipJobResultSchema = z.discriminatedUnion('code', [
  z.object({ code: z.literal('ACCEPTED'), job: ClipJobDtoSchema }),
  z.object({ code: z.literal('DUPLICATE_BOOKMARK'), docId: Id }),
]);

export type SubmitClipJobResult = z.infer<typeof SubmitClipJobResultSchema>;

export const ClipJobCheckpointSchema = z.discriminatedUnion('stepName', [
  z.strictObject({
    jobId: Id,
    stepName: z.literal('html_snapshot'),
    htmlSnapshotKey: z.string().min(1),
  }),
  z.strictObject({
    jobId: Id,
    stepName: z.literal('media_manifest'),
    mediaManifest: z.array(MediaAssetSchema),
  }),
  z.strictObject({
    jobId: Id,
    stepName: z.literal('audio'),
    mediaId: MediaAssetSchema.shape.id,
    audioBlobKey: z.string().min(1),
  }),
  z.strictObject({
    jobId: Id,
    stepName: z.literal('transcript'),
    mediaId: MediaAssetSchema.shape.id,
    transcript: z.array(VideoTranscriptSegmentSchema),
  }),
  z.strictObject({
    jobId: Id,
    stepName: z.literal('ai_summary'),
    mediaId: MediaAssetSchema.shape.id,
    aiSummaryMd: z.string().min(1),
  }),
]);

export type ClipJobCheckpoint = z.infer<typeof ClipJobCheckpointSchema>;

// Stored alongside jobId. A new lease resumes the same steps.
export function checkpointStepKey(checkpoint: ClipJobCheckpoint): string {
  return 'mediaId' in checkpoint
    ? `${checkpoint.stepName}:${checkpoint.mediaId}`
    : checkpoint.stepName;
}
