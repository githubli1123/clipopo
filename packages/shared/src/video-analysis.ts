import { z } from 'zod';
import { BlobHashHexSchema } from './primitives.js';
import { MAX_CLOUD_BLOB_BYTES } from './media-uri.js';

const file = z.strictObject({
  hash: BlobHashHexSchema.transform((h) => h.toLowerCase()),
  byteSize: z.int().positive().max(MAX_CLOUD_BLOB_BYTES),
  startSec: z.number().nonnegative(),
});
export const VideoAnalysisModeSchema = z.enum(['transcript', 'flash', 'pro', 'frames']);
export type VideoAnalysisMode = z.infer<typeof VideoAnalysisModeSchema>;
export const VideoAnalysisInputSchema = z
  .strictObject({
    docId: z.string().min(1).max(128),
    baseVersion: z.int().positive(),
    mediaId: z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/),
    sourceHash: BlobHashHexSchema.nullable(),
    mode: VideoAnalysisModeSchema,
    durationSec: z.number().positive(),
    longConfirmed: z.boolean(),
    audio: z.array(file).max(96),
    frames: z.array(file).max(8),
    text: z.string().trim().max(250000),
  })
  .refine((input) => {
    if (input.durationSec > 7200 && !input.longConfirmed) return false;
    const { mode, audio, frames, text } = input;
    if (
      ![audio, frames].every((list) =>
        list.every(
          (item, i) =>
            item.startSec < input.durationSec && (i === 0 || item.startSec > list[i - 1]!.startSec),
        ),
      )
    )
      return false;
    if (mode === 'transcript') return audio[0]?.startSec === 0 && !frames.length && !text;
    if (audio.length || frames.reduce((sum, item) => sum + item.byteSize, 0) > MAX_CLOUD_BLOB_BYTES)
      return false;
    if (mode === 'frames') return frames.length > 0 && !text;
    return !!text || frames.length > 0;
  }, '分析材料不完整、时间点无效或长视频未经确认');
export type VideoAnalysisInput = z.infer<typeof VideoAnalysisInputSchema>;
export const VideoAnalysisQuoteSchema = z.strictObject({
  credits: z.int().nonnegative(),
  steps: z.int().positive(),
  completedDocId: z.string().nullable(),
});
export const StartVideoAnalysisSchema = z.strictObject({
  input: VideoAnalysisInputSchema,
  maxCredits: z.int().nonnegative(),
});
