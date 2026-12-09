import { z } from 'zod';
import { createIpcResultSchema, type IpcResult } from './errors.js';

export const IPC_CHANNELS = {
  SYSTEM_HEALTH: 'clipopo:system:health',
  LOG_CLIENT_ERROR: 'clipopo:log:client-error',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

export const EmptyIpcInputSchema = z.undefined();

export const SystemHealthSchema = z.object({
  status: z.literal('ok'),
  platform: z.enum(['desktop', 'server']),
  timestamp: z.string().min(1),
  coreVersion: z.string().min(1),
});

export type SystemHealth = z.infer<typeof SystemHealthSchema>;

export const SystemHealthResultSchema = createIpcResultSchema(SystemHealthSchema);

export function parseSystemHealth(input: unknown): SystemHealth {
  return SystemHealthSchema.parse(input);
}

export function parseSystemHealthResult(input: unknown): IpcResult<SystemHealth> {
  return SystemHealthResultSchema.parse(input);
}

export const ClientErrorReportSchema = z.object({
  source: z.enum(['error-boundary', 'window-error', 'unhandled-rejection']),
  message: z.string().min(1).max(2000),
  stack: z.string().max(8000).optional(),
  componentStack: z.string().max(8000).optional(),
});

export type ClientErrorReport = z.infer<typeof ClientErrorReportSchema>;

export const AckSchema = z.object({
  accepted: z.literal(true),
});

export type Ack = z.infer<typeof AckSchema>;

export const AckResultSchema = createIpcResultSchema(AckSchema);

export function parseAckResult(input: unknown): IpcResult<Ack> {
  return AckResultSchema.parse(input);
}

export interface ClipopoDesktopBridge {
  getHealth(): Promise<IpcResult<SystemHealth>>;
  reportClientError(report: ClientErrorReport): Promise<IpcResult<Ack>>;
}
