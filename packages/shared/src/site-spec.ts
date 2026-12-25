import { z } from 'zod';
import { RuleMetaSelectorsSchema } from './clip.js';

export const ScrollPresetSchema = z.enum(['article_long', 'gallery_light', 'default']);

export type ScrollPreset = z.infer<typeof ScrollPresetSchema>;

export const CaptureUaModeSchema = z.enum(['chrome', 'native']);

export type CaptureUaMode = z.infer<typeof CaptureUaModeSchema>;

export const SiteIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Site id must be lowercase alphanumeric with - or _');

export type SiteId = z.infer<typeof SiteIdSchema>;

export const SiteCaptureConfigSchema = z.object({
  readySelectors: z.array(z.string().min(1)).default([]),
  minReadyTextLength: z.number().int().nonnegative().optional(),
  transientPathPrefixes: z.array(z.string().min(1)).optional(),
  transientGraceMs: z.number().int().positive().optional(),
  scrollPreset: ScrollPresetSchema.default('default'),
  stateExtractorId: z.string().min(1).optional(),
  uaMode: CaptureUaModeSchema.optional(),
});

export type SiteCaptureConfig = z.infer<typeof SiteCaptureConfigSchema>;

export const SiteGateConfigSchema = z.object({
  softModalCloseSelectors: z.array(z.string().min(1)).optional(),
  softModalContainerSelectors: z.array(z.string().min(1)).optional(),
  hardLoginPathPrefixes: z.array(z.string().min(1)).optional(),
  hardLoginSelectors: z.array(z.string().min(1)).optional(),
  hardLoginTexts: z.array(z.string().min(1)).optional(),
  challengeTitlePatterns: z.array(z.string().min(1)).optional(),
  challengeHtmlPatterns: z.array(z.string().min(1)).optional(),
});

export type SiteGateConfig = z.infer<typeof SiteGateConfigSchema>;

export const SiteCleanConfigSchema = z.object({
  contentSelector: z.string().min(1),
  removeSelectors: z.array(z.string().min(1)).optional(),
  keepSelectors: z.array(z.string().min(1)).optional(),
  metaSelectors: RuleMetaSelectorsSchema.optional(),
  adapterId: z.string().min(1).optional(),
});

export type SiteCleanConfig = z.infer<typeof SiteCleanConfigSchema>;

export const SiteSpecSchema = z.object({
  id: SiteIdSchema,
  label: z.string().min(1),
  enabled: z.boolean().default(true),
  hostPatterns: z.array(z.string().min(1)).min(1),
  urlPatterns: z.array(z.string().min(1)).optional(),
  capture: SiteCaptureConfigSchema.optional(),
  gates: SiteGateConfigSchema.optional(),
  clean: SiteCleanConfigSchema.optional(),
  _comment: z.string().optional(),
});

export type SiteSpec = z.infer<typeof SiteSpecSchema>;

export const SiteSpecArrayMergeModeSchema = z.enum(['append', 'replace']);

export type SiteSpecArrayMergeMode = z.infer<typeof SiteSpecArrayMergeModeSchema>;

export const SiteSpecOverrideSchema = z
  .object({
    id: SiteIdSchema,
    label: z.string().min(1).optional(),
    enabled: z.boolean().optional(),
    hostPatterns: z.array(z.string().min(1)).min(1).optional(),
    urlPatterns: z.array(z.string().min(1)).optional(),
    capture: SiteCaptureConfigSchema.partial().strict().optional(),
    gates: SiteGateConfigSchema.partial().strict().optional(),
    clean: SiteCleanConfigSchema.partial().strict().optional(),
    arrayMergeMode: SiteSpecArrayMergeModeSchema.optional(),
    _comment: z.string().optional(),
  })
  .strict();

export type SiteSpecOverride = z.infer<typeof SiteSpecOverrideSchema>;

export const SiteSpecsResponseSchema = z.object({
  version: z.string().min(1),
  count: z.number().int().nonnegative(),
  specs: z.array(SiteSpecSchema),
});

export type SiteSpecsResponse = z.infer<typeof SiteSpecsResponseSchema>;
