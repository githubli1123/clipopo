import { z } from 'zod';

export const IPC_CHANNELS = {
  SYSTEM_HEALTH: 'clipopo:system:health',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

export const SystemHealthSchema = z.object({
  status: z.literal('ok'),
  platform: z.enum(['desktop', 'server']),
  timestamp: z.string().min(1),
  coreVersion: z.string().min(1),
});

export type SystemHealth = z.infer<typeof SystemHealthSchema>;

export function parseSystemHealth(input: unknown): SystemHealth {
  return SystemHealthSchema.parse(input);
}
