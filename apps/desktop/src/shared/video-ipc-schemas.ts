import {
  VideoAnalysisModeSchema,
  SubmitClipJobSchema,
  VideoClipSettingsSchema,
} from '@clipopo/shared';
import { z } from 'zod';

const HttpUrlSchema = SubmitClipJobSchema.shape.url;

export const VideoJobStageSchema = z.enum([
  'queued',
  'probing',
  'subtitles',
  'downloading',
  'screenshotting',
  'archiving',
]);

export type VideoJobStage = z.infer<typeof VideoJobStageSchema>;

export const VideoJobStatusSchema = z.enum(['queued', 'running', 'failed']);

export type VideoJobStatus = z.infer<typeof VideoJobStatusSchema>;

export const VideoJobTraceEntrySchema = z.object({
  stage: VideoJobStageSchema,
  method: z.string().min(1),
  detail: z.string().min(1),
  ts: z.string().min(1),
});

export type VideoJobTraceEntry = z.infer<typeof VideoJobTraceEntrySchema>;

export const VideoReparseModeSchema = z.enum(['subtitles_only', 'full_reparse']);

export type VideoReparseMode = z.infer<typeof VideoReparseModeSchema>;

export const VideoJobDtoSchema = z.object({
  id: z.string().min(1),
  sourceKind: z.enum(['local_file', 'url', 'embedded_backfill', 'regenerate_note']),
  docId: z.string().min(1).optional(),
  mediaId: z.string().min(1).optional(),
  reparseMode: VideoReparseModeSchema.optional(),
  targetMode: z.enum(['overwrite', 'copy']).optional(),
  sourceLabel: z.string().min(1),
  displayTitle: z.string().min(1),
  status: VideoJobStatusSchema,
  stage: VideoJobStageSchema,
  message: z.string().min(1),
  steps: z.array(VideoJobTraceEntrySchema).default([]),
  queuePosition: z.number().int().nonnegative(),
  error: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type VideoJobDto = z.infer<typeof VideoJobDtoSchema>;

export const VideoPickFilesResultSchema = z.object({
  canceled: z.boolean(),
  filePaths: z.array(z.string().min(1)),
});

export type VideoPickFilesResult = z.infer<typeof VideoPickFilesResultSchema>;

export const VideoEnqueueLocalInputSchema = z.strictObject({
  filePaths: z.array(z.string().min(1).max(1000)).min(1).max(20),
});

export type VideoEnqueueLocalInput = z.infer<typeof VideoEnqueueLocalInputSchema>;

export const VideoEnqueueUrlsInputSchema = z.strictObject({
  urls: z.array(HttpUrlSchema).min(1).max(20),
});

export type VideoEnqueueUrlsInput = z.infer<typeof VideoEnqueueUrlsInputSchema>;

export const VideoMediaActionInputSchema = z.object({
  docId: z.string().min(1).max(128),
  mediaId: z.string().min(1).max(128),
});

export type VideoMediaActionInput = z.infer<typeof VideoMediaActionInputSchema>;

export const AnalyzeVideoSchema = VideoMediaActionInputSchema.extend({
  mode: VideoAnalysisModeSchema,
}).strict();
export type AnalyzeVideo = z.infer<typeof AnalyzeVideoSchema>;

export const VideoAttachLocalMediaInputSchema = z.object({
  docId: z.string().min(1).max(128),
  mediaId: z.string().min(1).max(128),
  filePath: z.string().min(1).max(1000),
});

export type VideoAttachLocalMediaInput = z.infer<typeof VideoAttachLocalMediaInputSchema>;

export const VideoRegenerateNoteInputSchema = z.strictObject({
  docId: z.string().min(1).max(128),
  reparseMode: VideoReparseModeSchema.optional(),
  targetMode: z.enum(['overwrite', 'copy']).optional(),
});

export type VideoRegenerateNoteInput = z.infer<typeof VideoRegenerateNoteInputSchema>;

export const VideoEnqueueLocalResultSchema = z.object({
  enqueued: z.array(VideoJobDtoSchema),
  skippedDuplicates: z.number().int().nonnegative(),
});

export type VideoEnqueueLocalResult = z.infer<typeof VideoEnqueueLocalResultSchema>;

export const VideoEnqueueUrlsResultSchema = VideoEnqueueLocalResultSchema.extend({
  duplicates: z.array(z.object({ url: HttpUrlSchema, docId: z.string().min(1) })),
});
export type VideoEnqueueUrlsResult = z.infer<typeof VideoEnqueueUrlsResultSchema>;

export const VideoJobIdInputSchema = z.object({
  jobId: z.string().min(1).max(128),
});

export type VideoJobIdInput = z.infer<typeof VideoJobIdInputSchema>;

export const VideoQueueUpdateEventSchema = z.object({
  jobs: z.array(VideoJobDtoSchema),
  completed: z
    .object({
      jobId: z.string().min(1),
      docId: z.string().min(1),
      warning: z.string().optional(),
      title: z.string(),
    })
    .optional(),
  failed: z
    .object({
      jobId: z.string().min(1),
      title: z.string(),
      error: z.string(),
    })
    .optional(),
});

export type VideoQueueUpdateEvent = z.infer<typeof VideoQueueUpdateEventSchema>;

export const VideoToolOverridesSchema = z.object({
  ffmpeg: z.string().max(1000).optional(),
  ffprobe: z.string().max(1000).optional(),
  'yt-dlp': z.string().max(1000).optional(),
  'js-runtime': z.string().max(1000).optional(),
});

export type VideoToolOverrides = z.infer<typeof VideoToolOverridesSchema>;

export const VideoSettingsDtoSchema = z.object({
  settings: VideoClipSettingsSchema,
  toolOverrides: VideoToolOverridesSchema,
  proxyUrl: z.string(),
});

export type VideoSettingsDto = z.infer<typeof VideoSettingsDtoSchema>;

export const VideoUpdateSettingsInputSchema = z.strictObject({
  settings: VideoClipSettingsSchema.optional(),
  toolOverrides: VideoToolOverridesSchema.optional(),
  proxyUrl: z.string().max(500).optional(),
});

export type VideoUpdateSettingsInput = z.infer<typeof VideoUpdateSettingsInputSchema>;

export const TranscriptCacheStatsSchema = z.object({
  count: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
});

export type TranscriptCacheStats = z.infer<typeof TranscriptCacheStatsSchema>;

export const ClearTranscriptCacheResultSchema = z.object({
  removedCount: z.number().int().nonnegative(),
});

export type ClearTranscriptCacheResult = z.infer<typeof ClearTranscriptCacheResultSchema>;
