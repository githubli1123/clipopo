import {
  createResultEnvelopeSchema,
  type ResultEnvelope,
  type SystemHealth,
} from '@clipopo/shared';
import { z } from 'zod';

export const IPC_CHANNELS = {
  SYSTEM_HEALTH: 'clipopo:system:health',
  LOG_CLIENT_ERROR: 'clipopo:log:client-error',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

export const EmptyIpcInputSchema = z.undefined();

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

export const AckEnvelopeSchema = createResultEnvelopeSchema(AckSchema);

export function parseAckEnvelope(input: unknown): ResultEnvelope<Ack> {
  return AckEnvelopeSchema.parse(input);
}

export interface ClipopoDesktopBridge {
  getHealth(): Promise<ResultEnvelope<SystemHealth>>;
  reportClientError(report: ClientErrorReport): Promise<ResultEnvelope<Ack>>;
}
