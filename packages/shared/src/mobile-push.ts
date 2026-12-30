import { z } from 'zod';

export const MobilePushPreferenceSchema = z.discriminatedUnion('enabled', [
  z.strictObject({ enabled: z.literal(false) }),
  z.strictObject({
    enabled: z.literal(true),
    token: z
      .string()
      .max(256)
      .regex(/^(?:Expo|Exponent)PushToken\[[A-Za-z0-9_-]{8,}\]$/),
  }),
]);
export const MobilePushStateSchema = z.strictObject({ enabled: z.boolean() });
export const ClipJobNotificationSchema = z.strictObject({
  jobId: z.string().min(1).max(128),
  status: z.enum(['completed', 'waiting_human', 'failed']),
});
export type ClipJobNotification = z.infer<typeof ClipJobNotificationSchema>;
export type MobilePushPreference = z.infer<typeof MobilePushPreferenceSchema>;
