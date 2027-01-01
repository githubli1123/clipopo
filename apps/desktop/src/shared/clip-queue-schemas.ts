import { JobCreditsSchema, SubmitClipJobSchema } from '@clipopo/shared';
import { z } from 'zod';

export const ClipTaskStatusSchema = z.enum(['queued', 'running', 'failed']);

export type ClipTaskStatus = z.infer<typeof ClipTaskStatusSchema>;

export const ClipTaskStageSchema = z.enum([
  'queued',
  'loading',
  'waiting_user',
  'extracting',
  'archiving',
  'processing_ai',
]);

export type ClipTaskStage = z.infer<typeof ClipTaskStageSchema>;

export const ArticleReparseModeSchema = z.enum(['full', 'repair_media']);

export type ArticleReparseMode = z.infer<typeof ArticleReparseModeSchema>;

export const ReparseTargetModeSchema = z.enum(['overwrite', 'copy']);

export type ReparseTargetMode = z.infer<typeof ReparseTargetModeSchema>;

export const ClipTaskDtoSchema = z.object({
  id: z.string().min(1),
  docId: z.string().min(1).optional(),
  reparseMode: ArticleReparseModeSchema.optional(),
  targetMode: ReparseTargetModeSchema.optional(),
  url: z.string(),
  displayTitle: z.string().min(1),
  status: ClipTaskStatusSchema,
  stage: ClipTaskStageSchema,
  analysis: z.boolean().optional(),
  video: z.boolean().optional(),
  credits: JobCreditsSchema.optional(),
  message: z.string().min(1),
  gateKind: z.enum(['login_wall', 'challenge', 'long_video']).optional(),
  verificationExpiresAt: z.iso.datetime().optional(),
  verificationPageClosed: z.boolean().optional(),
  siteLabel: z.string().min(1).optional(),
  failedStage: z.string().optional(),
  error: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type ClipTaskDto = z.infer<typeof ClipTaskDtoSchema>;

export const ClipReparseInputSchema = z.object({
  docId: z.string().min(1).max(128),
  mode: ArticleReparseModeSchema.default('full'),
  targetMode: ReparseTargetModeSchema.default('overwrite'),
});

export type ClipReparseInput = z.infer<typeof ClipReparseInputSchema>;

const HttpUrlSchema = SubmitClipJobSchema.shape.url;

export const ClipEnqueueInputSchema = z
  .strictObject({
    urls: z.array(HttpUrlSchema).min(1).max(50),
    overwriteDocId: z.string().min(1).max(128).optional(),
    saveAsNew: z.boolean().optional(),
  })
  .refine(
    (input) =>
      !(input.overwriteDocId && input.saveAsNew) &&
      (input.urls.length === 1 || !(input.overwriteDocId || input.saveAsNew)),
    '请逐篇选择另存或覆盖。',
  );

export type ClipEnqueueInput = z.infer<typeof ClipEnqueueInputSchema>;

export const ClipEnqueueResultSchema = z.object({
  enqueued: z.array(ClipTaskDtoSchema),
  failed: z.array(z.object({ url: HttpUrlSchema, error: z.string() })).optional(),
  duplicates: z.array(z.object({ url: HttpUrlSchema, docId: z.string().min(1) })),
  skippedDuplicates: z.number().int().nonnegative(),
});

export type ClipEnqueueResult = z.infer<typeof ClipEnqueueResultSchema>;

export const ClipTaskIdInputSchema = z.object({
  taskId: z.string().min(1).max(128),
});

export type ClipTaskIdInput = z.infer<typeof ClipTaskIdInputSchema>;

export const ClipQueueUpdateEventSchema = z.object({
  tasks: z.array(ClipTaskDtoSchema),
  syncError: z.string().optional(),
  completed: z
    .object({
      taskId: z.string().min(1),
      docId: z.string().min(1),
      title: z.string(),
      degradedReasons: z.array(z.string().min(1)).optional(),
    })
    .optional(),
  failed: z
    .object({
      taskId: z.string().min(1),
      title: z.string(),
      error: z.string(),
    })
    .optional(),
});

export type ClipQueueUpdateEvent = z.infer<typeof ClipQueueUpdateEventSchema>;
