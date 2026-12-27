import { z } from 'zod';
import { BlobHashHexSchema } from './document.js';

export const RELEASE_TARGETS = ['darwin-arm64', 'darwin-x64', 'win32-x64'] as const;

export const ReleaseTargetSchema = z.enum(RELEASE_TARGETS);

export type ReleaseTarget = z.infer<typeof ReleaseTargetSchema>;

export const ReleaseAssetSchema = z.object({
  key: z.string().min(1).max(512),
  sha256: BlobHashHexSchema,
  size: z.number().int().positive(),
});

export type ReleaseAsset = z.infer<typeof ReleaseAssetSchema>;

export const ReleaseAssetsMapSchema = z.object({
  'darwin-arm64': ReleaseAssetSchema.optional(),
  'darwin-x64': ReleaseAssetSchema.optional(),
  'win32-x64': ReleaseAssetSchema.optional(),
});

export type ReleaseAssetsMap = z.infer<typeof ReleaseAssetsMapSchema>;

export const ReleaseManifestSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, 'Invalid semver version'),
  releasedAt: z.string().min(1),
  notes: z.string().max(4000).default(''),
  assets: ReleaseAssetsMapSchema,
});

export type ReleaseManifest = z.infer<typeof ReleaseManifestSchema>;

export const ReleaseDownloadUrlsSchema = z.object({
  'darwin-arm64': z.url({ protocol: /^https?$/ }).optional(),
  'darwin-x64': z.url({ protocol: /^https?$/ }).optional(),
  'win32-x64': z.url({ protocol: /^https?$/ }).optional(),
});

export type ReleaseDownloadUrls = z.infer<typeof ReleaseDownloadUrlsSchema>;

export const LatestReleaseResponseSchema = z.object({
  manifestRaw: z.string().min(2).max(65_536),
  signature: z.string().min(16).max(512),
  downloadUrls: ReleaseDownloadUrlsSchema,
  expiresAt: z.string().min(1),
});

export type LatestReleaseResponse = z.infer<typeof LatestReleaseResponseSchema>;
