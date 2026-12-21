import { z } from 'zod';

export const ClipTaskStatusSchema = z.enum(['queued', 'running', 'failed']);

export type ClipTaskStatus = z.infer<typeof ClipTaskStatusSchema>;

export const ClipTaskStageSchema = z.enum([
  'queued',
  'loading',
  'waiting_user',
  'extracting',
  'archiving',
]);

export type ClipTaskStage = z.infer<typeof ClipTaskStageSchema>;

export const ClipTaskDtoSchema = z.object({
  id: z.string().min(1),
  url: z.string().min(1),
  displayTitle: z.string().min(1),
  syncPolicy: z.enum(['inherit', 'local_only', 'cloud_sync']),
  status: ClipTaskStatusSchema,
  stage: ClipTaskStageSchema,
  message: z.string().min(1),
  gateKind: z.enum(['login_wall', 'challenge']).optional(),
  siteLabel: z.string().min(1).optional(),
  queuePosition: z.number().int().nonnegative(),
  error: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type ClipTaskDto = z.infer<typeof ClipTaskDtoSchema>;

export const ClipEnqueueInputSchema = z.object({
  urls: z.array(z.string().min(1).max(4000)).min(1).max(50),
  syncPolicy: z.enum(['inherit', 'local_only', 'cloud_sync']).default('inherit'),
});

export type ClipEnqueueInput = z.infer<typeof ClipEnqueueInputSchema>;

export const ClipEnqueueResultSchema = z.object({
  enqueued: z.array(ClipTaskDtoSchema),
  skippedDuplicates: z.number().int().nonnegative(),
});

export type ClipEnqueueResult = z.infer<typeof ClipEnqueueResultSchema>;

export const ClipTaskIdInputSchema = z.object({
  taskId: z.string().min(1).max(128),
});

export type ClipTaskIdInput = z.infer<typeof ClipTaskIdInputSchema>;

export const ClipQueueUpdateEventSchema = z.object({
  tasks: z.array(ClipTaskDtoSchema),
  completed: z
    .object({
      taskId: z.string().min(1),
      docId: z.string().min(1),
      title: z.string(),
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
