import { z } from 'zod';
import { BlobHashHexSchema } from './primitives.js';

export const CAPTURE_DOM_ATTRS = {
  hidden: 'data-clipopo-hidden',
  src: 'data-clipopo-src',
  motionSrc: 'data-clipopo-motion-src',
  width: 'data-clipopo-w',
  height: 'data-clipopo-h',
  mediaKind: 'data-clipopo-media-kind',
  mediaProvider: 'data-clipopo-media-provider',
  mediaPoster: 'data-clipopo-media-poster',
} as const;

export const CaptureProfileSchema = z.enum(['desktop', 'mobile', 'extension', 'raw_html']);

export type CaptureProfile = z.infer<typeof CaptureProfileSchema>;

export const MediaKindSchema = z.enum(['image', 'video', 'embed', 'audio', 'live_photo']);

export type MediaKind = z.infer<typeof MediaKindSchema>;

export const MediaStatusSchema = z.enum(['pending', 'local', 'remote_only', 'failed']);

export type MediaStatus = z.infer<typeof MediaStatusSchema>;

export const CaptureMetaHintsSchema = z.object({
  title: z.string().optional(),
  canonicalUrl: z.string().optional(),
  language: z.string().optional(),
  author: z.string().optional(),
  published: z.string().optional(),
  description: z.string().optional(),
});

export type CaptureMetaHints = z.infer<typeof CaptureMetaHintsSchema>;

export const CaptureMediaHintSchema = z.object({
  kind: MediaKindSchema,
  url: z.string().min(1),
  posterUrl: z.string().min(1).optional(),
  motionUrl: z.string().min(1).optional(),
  alt: z.string().optional(),
  title: z.string().optional(),
  width: z.number().int().nonnegative().optional(),
  height: z.number().int().nonnegative().optional(),
  mimeType: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
});

export type CaptureMediaHint = z.infer<typeof CaptureMediaHintSchema>;

export const MediaAssetSchema = z.object({
  id: z.string().min(1),
  kind: MediaKindSchema,
  sourceUrl: z.string().min(1),
  posterUrl: z.string().min(1).optional(),
  motionUrl: z.string().min(1).optional(),
  alt: z.string().optional(),
  caption: z.string().optional(),
  title: z.string().optional(),
  width: z.number().int().nonnegative().optional(),
  height: z.number().int().nonnegative().optional(),
  mimeType: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  blobHash: BlobHashHexSchema.nullable().optional(),
  posterBlobHash: BlobHashHexSchema.nullable().optional(),
  motionBlobHash: BlobHashHexSchema.nullable().optional(),
  status: MediaStatusSchema,
});

export type MediaAsset = z.infer<typeof MediaAssetSchema>;

export const CleanStrategySchema = z.enum([
  'override_rule',
  'site_adapter',
  'builtin_rule',
  'generic',
]);

export type CleanStrategy = z.infer<typeof CleanStrategySchema>;

export const CleanDiagnosticsSchema = z.object({
  strategy: CleanStrategySchema,
  fallbackFrom: z.string().min(1).optional(),
});

export type CleanDiagnostics = z.infer<typeof CleanDiagnosticsSchema>;

export const RuleMetaSelectorsSchema = z.object({
  title: z.string().min(1).optional(),
  author: z.string().min(1).optional(),
  published: z.string().min(1).optional(),
});

export type RuleMetaSelectors = z.infer<typeof RuleMetaSelectorsSchema>;

export const CleanRuleSchema = z.object({
  match: z.string().min(1),
  name: z.string().min(1).optional(),
  content: z.string().min(1),
  remove: z.array(z.string().min(1)).optional(),
  keep: z.array(z.string().min(1)).optional(),
  meta: RuleMetaSelectorsSchema.optional(),
  enabled: z.boolean().optional(),
  _comment: z.string().optional(),
});

export type CleanRule = z.infer<typeof CleanRuleSchema>;

export const CleanRequestSchema = z.object({
  url: z.url({ protocol: /^https?$/, message: 'URL must use http or https scheme' }),
  html: z.string().min(1).max(10_000_000),
  capturedAt: z.string().min(1).optional(),
  captureProfile: CaptureProfileSchema.optional(),
  metaHints: CaptureMetaHintsSchema.optional(),
  mediaHints: z.array(CaptureMediaHintSchema).max(500).optional(),
});

export type CleanRequest = z.infer<typeof CleanRequestSchema>;

export const ClipDocMetaSchema = z.object({
  title: z.string(),
  author: z.string().optional(),
  published: z.string().optional(),
});

export type ClipDocMeta = z.infer<typeof ClipDocMetaSchema>;

export const CleanUsedImageSchema = z.object({
  url: z.string().min(1),
  alt: z.string().optional(),
});

export type CleanUsedImage = z.infer<typeof CleanUsedImageSchema>;

export const CleanResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    markdown: z.string(),
    doc: ClipDocMetaSchema,
    usedImages: z.array(CleanUsedImageSchema),
    media: z.array(MediaAssetSchema).optional(),
    rule: z.string(),
    wordCount: z.number().int().nonnegative(),
    diagnostics: CleanDiagnosticsSchema.optional(),
  }),
  z.object({
    status: z.literal('no_rule'),
    domain: z.string(),
    message: z.string(),
  }),
  z.object({
    status: z.literal('error'),
    message: z.string(),
  }),
]);

export type CleanResult = z.infer<typeof CleanResultSchema>;

export const ClipRulesResponseSchema = z.object({
  version: z.string().min(1),
  count: z.number().int().nonnegative(),
  rules: z.array(CleanRuleSchema),
});

export type ClipRulesResponse = z.infer<typeof ClipRulesResponseSchema>;

const HttpUrlSchema = z.url({ protocol: /^https?$/ });
const SHARE_URL_CANDIDATE_RE = /https?:\/\/[^\s"'<>«»「」『』【】（）()，。！？、；：]+/i;
const SHARE_URL_WITH_PARENS_RE = /https?:\/\/[^\s"'<>«»「」『』【】（），。！？、；：]+/i;

function countChar(text: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ch) count++;
  }
  return count;
}

function trimTrailingUnbalancedPunctuation(raw: string): string {
  let candidate = raw;
  while (candidate.length > 0) {
    const last = candidate[candidate.length - 1] ?? '';
    if (/[.,;:!?]/.test(last)) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    if (last === ')' && countChar(candidate, ')') > countChar(candidate, '(')) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    if (last === ']' && countChar(candidate, ']') > countChar(candidate, '[')) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    break;
  }
  return candidate;
}

function tryNormalizeHttpUrl(raw: string): string | null {
  const parsed = HttpUrlSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function extractHttpUrlFromInput(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return null;
  }
  if (!/\s/.test(trimmed)) {
    const direct = tryNormalizeHttpUrl(trimmed);
    if (direct) {
      return direct;
    }
  }
  const match = SHARE_URL_WITH_PARENS_RE.exec(trimmed) ?? SHARE_URL_CANDIDATE_RE.exec(trimmed);
  if (!match?.[0]) {
    return null;
  }
  const cleaned = trimTrailingUnbalancedPunctuation(match[0]);
  return tryNormalizeHttpUrl(cleaned);
}
