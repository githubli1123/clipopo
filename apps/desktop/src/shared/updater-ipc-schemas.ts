import { z } from 'zod';

export const AppUpdatePhaseSchema = z.enum([
  'idle',
  'checking',
  'downloading',
  'verifying',
  'extracting',
  'ready',
  'installing',
  'error',
]);

export type AppUpdatePhase = z.infer<typeof AppUpdatePhaseSchema>;

export const AppUpdateInstallStageSchema = z.enum(['preparing', 'restarting']);

export type AppUpdateInstallStage = z.infer<typeof AppUpdateInstallStageSchema>;

export const AppUpdateStatusDtoSchema = z.object({
  status: AppUpdatePhaseSchema,
  currentVersion: z.string().min(1),
  availableVersion: z.string().nullable(),
  notes: z.string().nullable(),
  canAutoInstall: z.boolean(),
  progress: z.number().min(0).max(100).nullable(),
  transferredBytes: z.number().int().nonnegative().nullable(),
  totalBytes: z.number().int().nonnegative().nullable(),
  installStage: AppUpdateInstallStageSchema.nullable(),
  error: z.string().nullable(),
});

export type AppUpdateStatusDto = z.infer<typeof AppUpdateStatusDtoSchema>;

export const ApplyUpdateResultSchema = z.object({
  action: z.enum(['restarting', 'opened_folder']),
  message: z.string().optional(),
});

export type ApplyUpdateResult = z.infer<typeof ApplyUpdateResultSchema>;
