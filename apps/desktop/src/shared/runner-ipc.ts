import {
  DeviceListResponseSchema,
  ReorderRunnerDevicesRequestSchema,
  UpdateDeviceRequestSchema,
} from '@clipopo/shared';
import { z } from 'zod';
import { ClipTaskIdInputSchema } from './clip-queue-schemas.js';

const deviceId = z.string().regex(/^[\w-]{1,128}$/);
export const RunnerSettingsSchema = DeviceListResponseSchema.extend({
  currentDeviceId: deviceId,
  preventSleep: z.boolean(),
});
export type RunnerSettings = z.infer<typeof RunnerSettingsSchema>;

export const RunnerChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('update'), deviceId, patch: UpdateDeviceRequestSchema }),
  z.strictObject({ kind: z.literal('remove'), deviceId }),
  ReorderRunnerDevicesRequestSchema.extend({ kind: z.literal('order') }),
  z.strictObject({ kind: z.literal('sleep'), enabled: z.boolean() }),
]);
export type RunnerChange = z.infer<typeof RunnerChangeSchema>;
export const RunnerUpdateSchema = z.strictObject({
  currentDeviceId: deviceId,
  change: RunnerChangeSchema,
});
export const VerifyTaskSchema = ClipTaskIdInputSchema.extend({
  action: z.enum(['takeover', 'resume', 'confirm_duration']),
}).strict();
export type VerifyTask = z.infer<typeof VerifyTaskSchema>;
