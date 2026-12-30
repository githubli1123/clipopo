import {
  AppErrorCodeSchema,
  BlobHashHexSchema,
  createResultEnvelopeSchema,
  DeviceInfoSchema,
  DocumentKindSchema,
  extractHttpUrlFromInput,
  FolderPathSchema,
  MAX_CLOUD_BLOB_BYTES,
  MediaAssetSchema,
  type ResultEnvelope,
  type SyncPolicy,
  type SyncStatus,
  UserProfileSchema,
} from '@clipopo/shared';
import { z } from 'zod';

const DesktopSyncPolicySchema: z.ZodType<SyncPolicy> = z.enum([
  'inherit',
  'local_only',
  'cloud_sync',
]);

const DesktopSyncStatusSchema: z.ZodType<SyncStatus> = z.enum([
  'local',
  'pending_upload',
  'synced',
  'conflict',
  'pending_cloud_revoke',
  'deleted',
]);

export const DesktopDocDtoSchema = z.object({
  id: z.string().min(1),
  kind: DocumentKindSchema,
  title: z.string(),
  contentMd: z.string(),
  folderPath: FolderPathSchema.nullable().optional(),
  tags: z.array(z.string()),
  sourceUrl: z.string().nullable(),
  author: z.string().nullable(),
  publishedAt: z.string().nullable(),
  clipRule: z.string().nullable(),
  wordCount: z.number().int().nonnegative(),
  assetHashes: z.array(BlobHashHexSchema),
  mediaManifest: z.array(MediaAssetSchema).optional(),
  syncPolicy: DesktopSyncPolicySchema,
  syncStatus: DesktopSyncStatusSchema,
  baseVersion: z.number().int().nonnegative(),
  syncSeq: z.int().nonnegative().optional(),
  hasPreviousSnapshot: z.boolean().optional(),
  localRev: z.number().int().positive().optional(),
  conflictOf: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  deletedAt: z.string().nullable(),
});

export type DesktopDocDto = z.infer<typeof DesktopDocDtoSchema>;

export const DocsListInputSchema = z
  .object({
    kind: DocumentKindSchema.optional(),
    query: z.string().max(200).optional(),
    deletedOnly: z.boolean().optional(),
  })
  .optional();

export type DocsListInput = z.infer<typeof DocsListInputSchema>;

export const DocsGetInputSchema = z.object({
  id: z.string().min(1).max(128),
});

export const DocsCreateNoteInputSchema = z.object({
  copyFromId: z.string().min(1).max(128).optional(),
  title: z.string().min(1).max(500),
  contentMd: z.string().max(5_000_000).default(''),
  folderPath: FolderPathSchema.nullable().optional(),
  tags: z.array(z.string().min(1).max(64)).max(50).default([]),
});

export type DocsCreateNoteInput = z.infer<typeof DocsCreateNoteInputSchema>;

export const DocsUpdateInputSchema = z
  .object({
    baseVersion: z.int().nonnegative().optional(),
    forceOverwrite: z.boolean().optional(),
    id: z.string().min(1).max(128),
    title: z.string().min(1).max(500).optional(),
    contentMd: z.string().max(5_000_000).optional(),
    folderPath: FolderPathSchema.nullable().optional(),
    tags: z.array(z.string().min(1).max(64)).max(50).optional(),
  })
  .refine((input) => {
    const hasBody = input.title !== undefined || input.contentMd !== undefined;
    const hasMetadata = input.tags !== undefined || input.folderPath !== undefined;
    return hasBody
      ? input.baseVersion !== undefined && !hasMetadata
      : hasMetadata && input.forceOverwrite === undefined;
  }, '保存正文需要编辑时的版本号，目录和标签请单独更新。');

export const DocsUpdateResultSchema = z.union([
  DesktopDocDtoSchema,
  z.object({ conflict: DesktopDocDtoSchema }),
]);
export type DocsUpdateResult = z.infer<typeof DocsUpdateResultSchema>;

export type DocsUpdateInput = z.infer<typeof DocsUpdateInputSchema>;

export const ClipStartInputSchema = z.object({
  url: z
    .string()
    .min(1)
    .max(4000)
    .transform((raw, ctx) => {
      const extracted = extractHttpUrlFromInput(raw);
      if (!extracted) {
        ctx.addIssue({
          code: 'custom',
          message: 'URL must use http or https scheme',
        });
        return z.NEVER;
      }
      return extracted;
    }),
  syncPolicy: DesktopSyncPolicySchema.default('inherit'),
});

export type ClipStartInput = z.infer<typeof ClipStartInputSchema>;

export const ClipProgressStageSchema = z.enum([
  'loading',
  'waiting_user',
  'extracting',
  'archiving',
]);

export type ClipProgressStage = z.infer<typeof ClipProgressStageSchema>;

export const ClipProgressEventSchema = z.object({
  stage: ClipProgressStageSchema,
  message: z.string().min(1),
  gateKind: z.enum(['login_wall', 'challenge']).optional(),
  siteLabel: z.string().min(1).optional(),
});

export type ClipProgressEvent = z.infer<typeof ClipProgressEventSchema>;

export const AuthRegisterInputSchema = z.object({
  serverUrl: z.url({ protocol: /^https?$/ }).optional(),
  email: z.email(),
  password: z.string().min(8).max(128),
  deviceName: z.string().min(1).max(100),
  inviteCode: z.string().min(1).max(128).optional(),
  rememberPassword: z.boolean().optional(),
});

export type AuthRegisterInput = z.infer<typeof AuthRegisterInputSchema>;

export const AuthLoginInputSchema = z.object({
  serverUrl: z.url({ protocol: /^https?$/ }).optional(),
  email: z.email(),
  password: z.string().min(1).max(128),
  deviceName: z.string().min(1).max(100),
  rememberPassword: z.boolean().optional(),
});

export type AuthLoginInput = z.infer<typeof AuthLoginInputSchema>;

export const AuthProfileIdInputSchema = z.object({
  profileId: z.string().min(1).max(512),
});

export type AuthProfileIdInput = z.infer<typeof AuthProfileIdInputSchema>;

export const SavedAuthProfileDtoSchema = z.object({
  id: z.string().min(1),
  serverUrl: z.string().min(1),
  email: z.string().min(1),
  deviceName: z.string().min(1),
  hasSavedPassword: z.boolean(),
  lastUsedAt: z.string().min(1),
});

export type SavedAuthProfileDto = z.infer<typeof SavedAuthProfileDtoSchema>;

export const DesktopAuthStateSchema = z.object({
  authenticated: z.boolean(),
  serverUrl: z.string().min(1),
  user: UserProfileSchema.nullable(),
  device: DeviceInfoSchema.nullable(),
});

export type DesktopAuthState = z.infer<typeof DesktopAuthStateSchema>;

export const SyncStatusDtoSchema = z.object({
  state: z.enum(['idle', 'syncing', 'error']),
  lastSyncedAt: z.string().nullable(),
  lastError: z.string().nullable(),
  lastErrorCode: AppErrorCodeSchema.nullable().optional(),
});

export type SyncStatusDto = z.infer<typeof SyncStatusDtoSchema>;

export const SyncRunSummarySchema = z.object({
  status: z.enum(['ok', 'unauthenticated', 'error']),
  pulled: z.number().int().nonnegative(),
  errorCode: AppErrorCodeSchema.optional(),
  error: z.string().optional(),
});

export type SyncRunSummaryDto = z.infer<typeof SyncRunSummarySchema>;

export const DesktopSettingsDtoSchema = z.object({
  defaultSyncPolicy: z.enum(['local_only', 'cloud_sync']),
  mirrorEnabled: z.boolean(),
  mirrorTargetDir: z.string(),
  serverUrl: z.string(),
  instanceName: z.string().nullable(),
});

export type DesktopSettingsDto = z.infer<typeof DesktopSettingsDtoSchema>;

export const SettingsSetMirrorConfigInputSchema = z.object({
  enabled: z.boolean(),
  targetDir: z.string().max(1000),
});

export type SettingsSetMirrorConfigInput = z.infer<typeof SettingsSetMirrorConfigInputSchema>;

export const PickMirrorDirResultSchema = z.object({
  canceled: z.boolean(),
  path: z.string().nullable(),
});

export type PickMirrorDirResult = z.infer<typeof PickMirrorDirResultSchema>;

export const MirrorAllResultSchema = z.object({
  mirrored: z.number().int().nonnegative(),
});

export type MirrorAllResult = z.infer<typeof MirrorAllResultSchema>;

export const CleanupBlobsResultSchema = z.object({
  removedCount: z.number().int().nonnegative(),
  freedBytes: z.number().int().nonnegative(),
  skippedRecentCount: z.number().int().nonnegative(),
});

export type CleanupBlobsResult = z.infer<typeof CleanupBlobsResultSchema>;

export const MAX_INGEST_IMAGE_BYTES = MAX_CLOUD_BLOB_BYTES;

export const ALLOWED_INGEST_IMAGE_MIMES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
] as const;

export const BlobsIngestImageInputSchema = z.object({
  mimeType: z.enum(ALLOWED_INGEST_IMAGE_MIMES),
  bytes: z
    .instanceof(Uint8Array)
    .refine((b) => b.byteLength > 0 && b.byteLength <= MAX_INGEST_IMAGE_BYTES, {
      message: 'Image size must be between 1 byte and 25MB',
    }),
  fileName: z.string().max(260).optional(),
});

export type BlobsIngestImageInput = z.infer<typeof BlobsIngestImageInputSchema>;

export const BlobsIngestImageResultSchema = z.object({
  hash: BlobHashHexSchema,
  mimeType: z.string().min(1),
  byteSize: z.number().int().nonnegative(),
});

export type BlobsIngestImageResult = z.infer<typeof BlobsIngestImageResultSchema>;

export const DesktopDocSummaryDtoSchema = DesktopDocDtoSchema.omit({
  contentMd: true,
  mediaManifest: true,
});

export type DesktopDocSummaryDto = z.infer<typeof DesktopDocSummaryDtoSchema>;

export function parseTypedEnvelope<T>(
  valueSchema: z.ZodType<T>,
  input: unknown,
): ResultEnvelope<T> {
  return createResultEnvelopeSchema(valueSchema).parse(input);
}
