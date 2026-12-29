import { createHmac, timingSafeEqual } from 'node:crypto';
import type { BlobDownloadUrlResponse } from '@clipopo/shared';
import { presignS3GetUrl } from '../releases/s3-presign.js';
import type { StoredBlobMeta } from '../repositories/types.js';

export interface BlobS3PresignConfig {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle?: boolean;
  readonly expiresInSeconds?: number;
}

export interface LocalBlobDownloadPayload {
  readonly uid: string;
  readonly hash: string;
  readonly exp: number;
}

const DEFAULT_EXPIRES_SEC = 300;

export function signLocalBlobDownloadToken(
  input: { readonly userId: string; readonly hash: string },
  secret: string,
  now: Date,
  expiresInSeconds = DEFAULT_EXPIRES_SEC,
): { readonly token: string; readonly expiresAt: string } {
  const exp = Math.floor(now.getTime() / 1000) + Math.max(1, Math.floor(expiresInSeconds));
  const payload: LocalBlobDownloadPayload = {
    uid: input.userId,
    hash: input.hash.toLowerCase(),
    exp,
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return {
    token: `${body}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export function verifyLocalBlobDownloadToken(
  token: string,
  secret: string,
  now: Date,
): LocalBlobDownloadPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;

  const expected = createHmac('sha256', secret).update(body).digest();
  const actual = Buffer.from(sig, 'base64url');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8'),
    ) as Partial<LocalBlobDownloadPayload>;
    if (
      typeof parsed.uid !== 'string' ||
      typeof parsed.hash !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (parsed.exp <= Math.floor(now.getTime() / 1000)) {
      return null;
    }
    return { uid: parsed.uid, hash: parsed.hash, exp: parsed.exp };
  } catch {
    return null;
  }
}

export function buildBlobDownloadUrl(params: {
  readonly meta: StoredBlobMeta;
  readonly requestOrigin: string;
  readonly secret: string;
  readonly now: Date;
  readonly expiresInSeconds: number;
  readonly s3Presign?: BlobS3PresignConfig;
}): BlobDownloadUrlResponse {
  const ttl = params.s3Presign?.expiresInSeconds ?? params.expiresInSeconds;
  if (params.s3Presign) {
    const url = presignS3GetUrl({
      endpoint: params.s3Presign.endpoint,
      bucket: params.s3Presign.bucket,
      region: params.s3Presign.region,
      key: params.meta.storageKey,
      accessKeyId: params.s3Presign.accessKeyId,
      secretAccessKey: params.s3Presign.secretAccessKey,
      forcePathStyle: params.s3Presign.forcePathStyle,
      expiresInSeconds: ttl,
      now: params.now,
    });
    return {
      url,
      expiresAt: new Date(params.now.getTime() + ttl * 1000).toISOString(),
      mimeType: params.meta.mimeType,
      byteSize: params.meta.byteSize,
    };
  }

  const { token, expiresAt } = signLocalBlobDownloadToken(
    { userId: params.meta.userId, hash: params.meta.hash },
    params.secret,
    params.now,
    ttl,
  );
  const origin = params.requestOrigin.replace(/\/+$/, '');
  return {
    url: `${origin}/v1/blobs/signed/${token}`,
    expiresAt,
    mimeType: params.meta.mimeType,
    byteSize: params.meta.byteSize,
  };
}
