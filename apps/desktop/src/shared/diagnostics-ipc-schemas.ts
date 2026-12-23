import { ClipTraceRecordSchema } from '@clipopo/shared';
import { z } from 'zod';

export const DiagnosticsStatusDtoSchema = z.object({
  uploadEnabled: z.boolean(),
  traceCount: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  maxBytes: z.number().int().positive(),
  pendingUploads: z.number().int().nonnegative(),
  rootDir: z.string().min(1),
});

export type DiagnosticsStatusDto = z.infer<typeof DiagnosticsStatusDtoSchema>;

export const DiagnosticsSetUploadInputSchema = z.object({
  uploadEnabled: z.boolean(),
});

export type DiagnosticsSetUploadInput = z.infer<typeof DiagnosticsSetUploadInputSchema>;

export const DiagnosticsTraceQuerySchema = z.object({
  traceId: z.string().min(1).max(128).optional(),
  taskId: z.string().min(1).max(128).optional(),
  documentId: z.string().min(1).max(128).optional(),
});

export type DiagnosticsTraceQuery = z.infer<typeof DiagnosticsTraceQuerySchema>;

export const DiagnosticsOpenDirInputSchema = DiagnosticsTraceQuerySchema.optional();

export type DiagnosticsOpenDirInput = z.infer<typeof DiagnosticsOpenDirInputSchema>;

export const DiagnosticsClearResultSchema = z.object({
  removedCount: z.number().int().nonnegative(),
  freedBytes: z.number().int().nonnegative(),
});

export type DiagnosticsClearResult = z.infer<typeof DiagnosticsClearResultSchema>;

export const DiagnosticsTraceNullableSchema = ClipTraceRecordSchema.nullable();
