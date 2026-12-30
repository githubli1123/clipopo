import { z } from 'zod';
import { BlobHashHexSchema } from './primitives.js';

export const ModelTierSchema = z.enum(['flash', 'pro']);
export type ModelTier = z.infer<typeof ModelTierSchema>;

const AiServiceSchema = z.enum([...ModelTierSchema.options, 'asr']);
export type AiService = z.infer<typeof AiServiceSchema>;

const mediaId = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((value) => !value.includes('\0'));
const imageHash = BlobHashHexSchema.transform((value) => value.toLowerCase());
export const JobAiRequestSchema = z
  .discriminatedUnion('stepName', [
    z.strictObject({ stepName: z.literal('transcript'), mediaId }),
    z.strictObject({
      stepName: z.literal('ai_summary'),
      mediaId,
      modelTier: ModelTierSchema,
      instruction: z.string().trim().min(1).max(2000),
      text: z.string().trim().max(64000).default(''),
      imageHashes: z.array(imageHash).max(8).default([]),
    }),
  ])
  .refine(
    (input) => input.stepName === 'transcript' || !!input.text || input.imageHashes.length > 0,
    '请提供字幕、文字或预览帧。',
  );
export type JobAiRequest = z.infer<typeof JobAiRequestSchema>;

export const JobCreditsSchema = z
  .strictObject({
    activeService: AiServiceSchema.optional(),
    estimated: z.int().nonnegative(),
    reserved: z.int().nonnegative(),
    consumed: z.int().nonnegative(),
  })
  .refine(
    ({ activeService, estimated, reserved, consumed }) =>
      reserved + consumed <= estimated && reserved > 0 === (activeService !== undefined),
    '积分预留和结算信息不一致。',
  );
export type JobCredits = z.infer<typeof JobCreditsSchema>;
