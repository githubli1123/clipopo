import { describe, expect, it } from 'vitest';
import { presignS3GetUrl } from './s3-presign.js';

describe('presignS3GetUrl', () => {
  it('builds a deterministic virtual-hosted SigV4 URL for Tencent COS', () => {
    const url = presignS3GetUrl({
      endpoint: 'https://cos.ap-shanghai.myqcloud.com',
      bucket: 'webclip-1381111088',
      region: 'ap-shanghai',
      key: 'releases/0.1.0/Clipopo-darwin-arm64.zip',
      accessKeyId: 'AKIDTESTKEY123456',
      secretAccessKey: 'SECRETKEYTEST123456',
      expiresInSeconds: 900,
      now: new Date('2026-12-27T12:00:00.000Z'),
    });

    const parsed = new URL(url);
    expect(parsed.protocol).toBe('https:');
    expect(parsed.host).toBe('webclip-1381111088.cos.ap-shanghai.myqcloud.com');
    expect(parsed.pathname).toBe('/releases/0.1.0/Clipopo-darwin-arm64.zip');
    expect(parsed.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(parsed.searchParams.get('X-Amz-Credential')).toBe(
      'AKIDTESTKEY123456/20261227/ap-shanghai/s3/aws4_request',
    );
    expect(parsed.searchParams.get('X-Amz-Date')).toBe('20261227T120000Z');
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(parsed.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
    expect(parsed.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('supports path-style URLs and encodes special characters in keys', () => {
    const url = presignS3GetUrl({
      endpoint: 'https://cos.ap-shanghai.myqcloud.com',
      bucket: 'webclip-1381111088',
      region: 'ap-shanghai',
      key: '/releases/0.1.0/Clipopo (arm64).zip',
      accessKeyId: 'AKIDTEST',
      secretAccessKey: 'SECRETTEST',
      expiresInSeconds: 300,
      forcePathStyle: true,
      now: new Date('2026-12-27T12:00:00.000Z'),
    });

    const parsed = new URL(url);
    expect(parsed.host).toBe('cos.ap-shanghai.myqcloud.com');
    expect(parsed.pathname).toBe('/webclip-1381111088/releases/0.1.0/Clipopo%20%28arm64%29.zip');
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('300');
  });
});
