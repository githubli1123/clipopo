import { z } from 'zod';
import { createResultEnvelopeSchema, type ResultEnvelope } from './errors.js';

export const SystemHealthSchema = z.object({
  status: z.literal('ok'),
  platform: z.enum(['desktop', 'server']),
  timestamp: z.string().min(1),
  coreVersion: z.string().min(1),
});

export type SystemHealth = z.infer<typeof SystemHealthSchema>;

export const SystemHealthEnvelopeSchema = createResultEnvelopeSchema(SystemHealthSchema);

export function parseSystemHealth(input: unknown): SystemHealth {
  return SystemHealthSchema.parse(input);
}

export function parseSystemHealthEnvelope(input: unknown): ResultEnvelope<SystemHealth> {
  return SystemHealthEnvelopeSchema.parse(input);
}
