import { z } from 'zod';

export const LegacyLocalDataSummarySchema = z.object({
  unownedCount: z.number().int().nonnegative(),
  localOnlyCount: z.number().int().nonnegative(),
  conflictCount: z.number().int().nonnegative(),
  pendingRevokeCount: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
});

export type LegacyLocalDataSummaryDto = z.infer<typeof LegacyLocalDataSummarySchema>;

export const ExportMarkdownInputSchema = z.object({
  scope: z.enum(['workspace', 'legacy_local']).default('workspace'),
  targetDir: z.string().min(1).max(1000).optional(),
});

export type ExportMarkdownInput = z.infer<typeof ExportMarkdownInputSchema>;

export const MarkdownExportResultSchema = z.object({
  canceled: z.boolean(),
  targetDir: z.string().nullable(),
  exportedCount: z.number().int().nonnegative(),
  assetCount: z.number().int().nonnegative(),
  exportedDocIds: z.array(z.string().min(1)),
});

export type MarkdownExportResultDto = z.infer<typeof MarkdownExportResultSchema>;

export const ClearLegacyLocalInputSchema = z.object({
  exportedDocIds: z.array(z.string().min(1)).min(1),
  verifiedTargetDir: z.string().min(1).max(1000),
});

export type ClearLegacyLocalInput = z.infer<typeof ClearLegacyLocalInputSchema>;

export const LegacyLocalClearResultSchema = z.object({
  deletedDocCount: z.number().int().nonnegative(),
  freedBlobCount: z.number().int().nonnegative(),
  freedBytes: z.number().int().nonnegative(),
});

export type LegacyLocalClearResultDto = z.infer<typeof LegacyLocalClearResultSchema>;

export const ImportMarkdownInputSchema = z.object({
  mode: z.enum(['directory', 'files']),
  paths: z.array(z.string().min(1).max(1000)).optional(),
});

export type ImportMarkdownInput = z.infer<typeof ImportMarkdownInputSchema>;

export const MarkdownImportErrorItemSchema = z.object({
  path: z.string().min(1),
  message: z.string().min(1),
});

export const MarkdownImportResultSchema = z.object({
  canceled: z.boolean(),
  importedCount: z.number().int().nonnegative(),
  flattenedFolderCount: z.number().int().nonnegative(),
  assetCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  errors: z.array(MarkdownImportErrorItemSchema),
});

export type MarkdownImportResultDto = z.infer<typeof MarkdownImportResultSchema>;
