import { z } from 'zod';

export const ExportMarkdownInputSchema = z.strictObject({
  targetDir: z.string().min(1).max(1000).optional(),
});

export type ExportMarkdownInput = z.infer<typeof ExportMarkdownInputSchema>;

export const MarkdownExportResultSchema = z.object({
  canceled: z.boolean(),
  targetDir: z.string().nullable(),
  exportedCount: z.number().int().nonnegative(),
  assetCount: z.number().int().nonnegative(),
});

export type MarkdownExportResultDto = z.infer<typeof MarkdownExportResultSchema>;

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
  attachmentIssues: z.array(MarkdownImportErrorItemSchema),
  errors: z.array(MarkdownImportErrorItemSchema),
});

export type MarkdownImportResultDto = z.infer<typeof MarkdownImportResultSchema>;
