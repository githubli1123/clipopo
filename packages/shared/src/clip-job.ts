import { StartVideoAnalysisSchema } from './video-analysis.js';
import { z } from 'zod';
import { JobCreditsSchema, type JobAiRequest } from './ai.js';
import { CleanDiagnosticsSchema, CleanRequestSchema, MediaAssetSchema } from './clip.js';
import { DocumentMediaItemPatchSchema } from './document.js';
import { AppErrorCodeSchema } from './errors.js';
import { FolderPathSchema } from './folder-path.js';
import { BlobHashHexSchema, HttpUrlSchema } from './primitives.js';
import { VideoTranscriptSegmentSchema } from './video.js';

const Id = z.string().min(1).max(128);
const IsoTime = z.iso.datetime({ offset: true });
const TargetRunner = z.enum(['auto', 'desktop', 'cloud']);
const JobPool = z.enum(['article', 'video']);
const Instruction = z.string().trim().min(1);

export const ClipJobGateReasonSchema = z.enum(['challenge', 'login_required', 'paywall']);
export type ClipJobGateReason = z.infer<typeof ClipJobGateReasonSchema>;

export const EgressModeSchema = z.enum(['direct', 'residential_proxy']);
export type EgressMode = z.infer<typeof EgressModeSchema>;

export const ClipJobEgressSchema = z.object({
  mode: EgressModeSchema,
  proxyGroup: z.string().min(1).nullable(),
});

export type ClipJobEgress = z.infer<typeof ClipJobEgressSchema>;

export const SubmitClipJobSchema = z
  .strictObject({
    url: HttpUrlSchema,
    targetRunner: TargetRunner.default('auto'),
    targetDeviceId: Id.optional(),
    overwriteDocId: Id.optional(),
    saveAsNew: z.boolean().optional(),
    folderPath: FolderPathSchema.nullish(),
    customInstruction: Instruction.optional(),
  })
  .refine(
    (input) => !(input.saveAsNew && input.overwriteDocId),
    'Cannot overwrite and save a new document at the same time',
  );

export type SubmitClipJob = z.infer<typeof SubmitClipJobSchema>;

export const ClipJobLeaseSchema = z.object({
  jobId: Id,
  leaseId: Id,
  ownerId: Id,
  expiresAt: IsoTime,
});

export type ClipJobLease = z.infer<typeof ClipJobLeaseSchema>;

const JobLocation = z.union([
  HttpUrlSchema,
  z.string().regex(/^clipopo:\/\/document\/[a-zA-Z0-9%_.~!()*'-]+$/),
]);
const jobFields = {
  id: Id,
  userId: Id,
  url: JobLocation,
  canonicalUrl: JobLocation,
  analysis: z.boolean().optional(),
  customInstruction: Instruction.nullable(),
  targetRunner: TargetRunner,
  targetDeviceId: Id.nullable().optional(),
  overwriteDocId: Id.nullable().optional(),
  folderPath: FolderPathSchema.nullish(),
  pool: JobPool,
  docId: Id.nullable(),
  credits: JobCreditsSchema.optional(),
  degradedReasons: z.array(z.string().min(1)).optional(),
  createdAt: IsoTime,
  updatedAt: IsoTime,
};

export const ClipJobDtoSchema = z.discriminatedUnion('status', [
  z.object({
    ...jobFields,
    status: z.enum(['queued', 'processing_ai', 'canceled']),
  }),
  z.object({
    ...jobFields,
    status: z.literal('waiting_human'),
    gateReason: z.union([ClipJobGateReasonSchema, z.literal('long_video')]).optional(),
  }),
  z.object({
    ...jobFields,
    status: z.enum(['leased', 'capturing']),
    lease: ClipJobLeaseSchema.pick({ ownerId: true, expiresAt: true }),
  }),
  z.object({ ...jobFields, status: z.literal('completed'), docId: Id }),
  z.object({
    ...jobFields,
    status: z.literal('failed'),
    errorCode: AppErrorCodeSchema,
    failedStage: z.string().min(1).optional(),
    errorMessage: z.string().min(1).optional(),
  }),
]);

export type ClipJobDto = z.infer<typeof ClipJobDtoSchema>;
export type ClipJobStatus = ClipJobDto['status'];

export const ListClipJobsQuerySchema = z.strictObject({
  cursor: Id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListClipJobsQuery = z.infer<typeof ListClipJobsQuerySchema>;

export const ListClipJobsResponseSchema = z.object({
  jobs: z.array(ClipJobDtoSchema),
  nextCursor: Id.nullable(),
});
export type ListClipJobsResponse = z.infer<typeof ListClipJobsResponseSchema>;

export const SubmitClipJobResultSchema = z.discriminatedUnion('code', [
  z.object({ code: z.literal('ACCEPTED'), job: ClipJobDtoSchema }),
  z.object({ code: z.literal('DUPLICATE_BOOKMARK'), docId: Id }),
]);

export type SubmitClipJobResult = z.infer<typeof SubmitClipJobResultSchema>;

const aiCheckpoints = [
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
] as const;

export const JobAiResponseSchema = z.strictObject({
  checkpoint: z.discriminatedUnion('stepName', aiCheckpoints),
});
export type JobAiResponse = z.infer<typeof JobAiResponseSchema>;

export const VideoCaptureSchema = z.strictObject({
  jobId: Id,
  stepName: z.literal('video_capture'),
  url: HttpUrlSchema,
  title: z.string().trim().min(1).max(500),
  durationSec: z.number().positive().optional(),
  blobHash: BlobHashHexSchema.nullable(),
  posterBlobHash: BlobHashHexSchema.nullable(),
  frames: z
    .array(z.strictObject({ hash: BlobHashHexSchema, startSec: z.number().nonnegative() }))
    .max(8),
  segments: z
    .array(VideoTranscriptSegmentSchema.extend({ text: z.string().trim().min(1).max(10000) }))
    .max(50000),
});
export type VideoCapture = z.infer<typeof VideoCaptureSchema>;

export const ClipJobCheckpointSchema = z.discriminatedUnion('stepName', [
  VideoCaptureSchema,
  z.strictObject({
    jobId: Id,
    stepName: z.literal('video_duration'),
    durationSec: z.number().gt(7200),
  }),
  z.strictObject({
    jobId: Id,
    stepName: z.literal('video_request'),
    overwriteVersion: z.int().positive().nullable(),
    longConfirmed: z.boolean(),
  }),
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
    stepName: z.literal('video_analysis'),
    plan: StartVideoAnalysisSchema,
  }),
  ...aiCheckpoints,
]);

export type ClipJobCheckpoint = z.infer<typeof ClipJobCheckpointSchema>;

// Stored alongside jobId. A new lease resumes the same steps.
export function checkpointStepKey(checkpoint: ClipJobCheckpoint | JobAiRequest): string {
  return 'mediaId' in checkpoint
    ? `${checkpoint.stepName}:${checkpoint.mediaId}`
    : checkpoint.stepName;
}

export const ClaimClipJobRequestSchema = z.strictObject({
  pools: z.array(JobPool).min(1).max(2).default(['article']),
  ownerId: Id.optional(),
});

export type ClaimClipJobRequest = z.infer<typeof ClaimClipJobRequestSchema>;

export const ClaimedClipJobSchema = z.object({
  job: ClipJobDtoSchema,
  lease: ClipJobLeaseSchema,
  egress: ClipJobEgressSchema,
  checkpoints: z.array(ClipJobCheckpointSchema),
  mediaWorkList: z.array(MediaAssetSchema).optional(),
});

export type ClaimedClipJob = z.infer<typeof ClaimedClipJobSchema>;

export const ClaimClipJobResponseSchema = z.object({
  claimed: ClaimedClipJobSchema.nullable(),
});

export type ClaimClipJobResponse = z.infer<typeof ClaimClipJobResponseSchema>;

export const RenewClipJobLeaseRequestSchema = z.strictObject({
  leaseId: Id,
});

export type RenewClipJobLeaseRequest = z.infer<typeof RenewClipJobLeaseRequestSchema>;

export const SubmitHtmlSnapshotRequestSchema = z.strictObject({
  leaseId: Id,
  snapshot: CleanRequestSchema,
});

export type SubmitHtmlSnapshotRequest = z.infer<typeof SubmitHtmlSnapshotRequestSchema>;

export const SubmitHtmlSnapshotResponseSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('cleaned'),
    job: ClipJobDtoSchema,
    mediaWorkList: z.array(MediaAssetSchema),
    diagnostics: CleanDiagnosticsSchema.optional(),
  }),
  z.object({
    outcome: z.literal('failed'),
    job: ClipJobDtoSchema,
    message: z.string().min(1),
  }),
]);

export type SubmitHtmlSnapshotResponse = z.infer<typeof SubmitHtmlSnapshotResponseSchema>;

export const SubmitClipJobCheckpointRequestSchema = z.strictObject({
  leaseId: Id,
  checkpoint: ClipJobCheckpointSchema,
});

export type SubmitClipJobCheckpointRequest = z.infer<typeof SubmitClipJobCheckpointRequestSchema>;

export const CompleteClipJobRequestSchema = z.strictObject({
  leaseId: Id,
  mediaUpdates: z.array(DocumentMediaItemPatchSchema).default([]),
});

export type CompleteClipJobRequest = z.infer<typeof CompleteClipJobRequestSchema>;

export const ReportClipJobGateRequestSchema = z.strictObject({
  leaseId: Id,
  gateReason: ClipJobGateReasonSchema,
  title: z.string().trim().min(1).max(500).optional(),
  finalUrl: HttpUrlSchema.optional(),
  message: z.string().trim().min(1).max(500).optional(),
});

export type ReportClipJobGateRequest = z.infer<typeof ReportClipJobGateRequestSchema>;

export const FailClipJobRequestSchema = z.strictObject({
  leaseId: Id,
  errorCode: AppErrorCodeSchema,
  failedStage: z.string().trim().min(1).max(64).optional(),
  errorMessage: z.string().trim().min(1).max(500).optional(),
});

export type FailClipJobRequest = z.infer<typeof FailClipJobRequestSchema>;

export const TakeoverClipJobRequestSchema = z.strictObject({
  deviceId: Id.optional(),
});

export type TakeoverClipJobRequest = z.infer<typeof TakeoverClipJobRequestSchema>;
