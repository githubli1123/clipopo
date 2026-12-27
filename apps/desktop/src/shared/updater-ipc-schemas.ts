import { z } from 'zod';

export const AppUpdatePhaseSchema = z.enum([
  'idle',
  'checking',
  'downloading',
  'ready',
  'installing',
  'error',
]);

export type AppUpdatePhase = z.infer<typeof AppUpdatePhaseSchema>;

export const AppUpdateStatusDtoSchema = z.object({
  status: AppUpdatePhaseSchema,
  currentVersion: z.string().min(1),
  availableVersion: z.string().nullable(),
  notes: z.string().nullable(),
  canAutoInstall: z.boolean(),
  error: z.string().nullable(),
});

export type AppUpdateStatusDto = z.infer<typeof AppUpdateStatusDtoSchema>;

export const ApplyUpdateResultSchema = z.object({
  action: z.enum(['restarting', 'opened_folder']),
  message: z.string().optional(),
});

export type ApplyUpdateResult = z.infer<typeof ApplyUpdateResultSchema>;
