import { describe, expect, it } from 'vitest';
import {
  LatestReleaseResponseSchema,
  ReleaseManifestSchema,
  ReleaseTargetSchema,
} from './release.js';

const VALID_SHA = 'a'.repeat(64);

describe('release contracts', () => {
  it('accepts valid targets and manifests', () => {
    expect(ReleaseTargetSchema.parse('darwin-arm64')).toBe('darwin-arm64');
    expect(ReleaseTargetSchema.parse('win32-x64')).toBe('win32-x64');
    expect(ReleaseTargetSchema.safeParse('linux-arm64').success).toBe(false);

    const manifest = ReleaseManifestSchema.parse({
      version: '0.1.0',
      releasedAt: '2026-12-27T12:00:00Z',
      notes: 'Initial release',
      assets: {
        'darwin-arm64': {
          key: 'releases/0.1.0/Clipopo-darwin-arm64.zip',
          sha256: VALID_SHA,
          size: 123456,
        },
      },
    });
    expect(manifest.version).toBe('0.1.0');
    expect(manifest.assets['darwin-arm64']?.size).toBe(123456);
  });

  it('rejects invalid versions, hashes, and sizes', () => {
    expect(
      ReleaseManifestSchema.safeParse({
        version: 'v0.1',
        releasedAt: '2026-12-27T12:00:00Z',
        assets: {},
      }).success,
    ).toBe(false);

    expect(
      ReleaseManifestSchema.safeParse({
        version: '0.1.0-beta.1',
        releasedAt: '2026-12-27T12:00:00Z',
        assets: {
          'win32-x64': {
            key: 'releases/0.1.0-beta.1/Clipopo-win32-x64.zip',
            sha256: 'not-a-sha',
            size: 100,
          },
        },
      }).success,
    ).toBe(false);
  });

  it('validates LatestReleaseResponseSchema', () => {
    const parsed = LatestReleaseResponseSchema.parse({
      manifestRaw: '{"version":"0.1.0"}',
      signature: 'A'.repeat(88),
      downloadUrls: {
        'darwin-arm64':
          'https://webclip-1381111088.cos.ap-shanghai.myqcloud.com/releases/0.1.0/Clipopo-darwin-arm64.zip?X-Amz-Signature=abc',
      },
      expiresAt: '2026-12-27T12:15:00.000Z',
    });
    expect(parsed.downloadUrls['darwin-arm64']).toContain('X-Amz-Signature=abc');

    expect(
      LatestReleaseResponseSchema.safeParse({
        manifestRaw: '{}',
        signature: 'short',
        downloadUrls: { 'darwin-arm64': 'ftp://example.com/file.zip' },
        expiresAt: '2026-12-27T12:15:00.000Z',
      }).success,
    ).toBe(false);
  });
});
