import { z } from 'zod';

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
    rule: z.string(),
    wordCount: z.number().int().nonnegative(),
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
