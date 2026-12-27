import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  RELEASE_TARGETS,
  ReleaseManifestSchema,
  type LatestReleaseResponse,
  type ReleaseTarget,
} from '@clipopo/shared';
import { presignS3GetUrl } from './s3-presign.js';

export interface ReleaseStore {
  getLatestRelease(target?: ReleaseTarget): Promise<LatestReleaseResponse | null>;
}

export interface CosReleaseStoreConfig {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly releasePrefix: string;
  readonly presignExpiresInSeconds: number;
  readonly forcePathStyle?: boolean;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
}

interface CachedManifest {
  readonly manifestRaw: string;
  readonly signature: string;
  readonly assets: Partial<Record<ReleaseTarget, { readonly key: string }>>;
  readonly fetchedAtMs: number;
}

function normalizePrefix(raw: string): string {
  const cleaned = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned) return 'releases/';
  return cleaned.endsWith('/') ? cleaned : `${cleaned}/`;
}

function isSafeReleaseKey(key: string, prefix: string): boolean {
  if (!key || key.startsWith('/') || key.includes('\\') || key.includes('\0')) {
    return false;
  }
  if (key.split('/').some((seg) => seg === '..' || seg === '.')) {
    return false;
  }
  return key.startsWith(prefix);
}

function isNotFoundS3Error(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const errObj = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return (
    errObj.name === 'NoSuchKey' ||
    errObj.name === 'NotFound' ||
    errObj.$metadata?.httpStatusCode === 404
  );
}

export class CosReleaseStore implements ReleaseStore {
  private readonly client: S3Client;
  private readonly prefix: string;
  private readonly cacheTtlMs: number;
  private readonly nowFn: () => number;
  private cache: CachedManifest | null = null;

  constructor(private readonly config: CosReleaseStoreConfig) {
    this.prefix = normalizePrefix(config.releasePrefix);
    this.cacheTtlMs = config.cacheTtlMs ?? 60_000;
    this.nowFn = config.now ?? (() => Date.now());
    this.client = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: config.forcePathStyle ?? false,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  private async fetchTextObject(key: string): Promise<string | null> {
    try {
      const response = await this.client.send(
        new GetObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
        }),
      );
      if (!response.Body) {
        return null;
      }
      return await response.Body.transformToString('utf8');
    } catch (error: unknown) {
      if (isNotFoundS3Error(error)) {
        return null;
      }
      throw error;
    }
  }

  private async loadManifest(): Promise<CachedManifest | null> {
    const nowMs = this.nowFn();
    if (this.cache && nowMs - this.cache.fetchedAtMs < this.cacheTtlMs) {
      return this.cache;
    }

    const [manifestRaw, signatureRaw] = await Promise.all([
      this.fetchTextObject(`${this.prefix}latest.json`),
      this.fetchTextObject(`${this.prefix}latest.json.sig`),
    ]);
    if (!manifestRaw || !signatureRaw) {
      return null;
    }

    const signature = signatureRaw.trim();
    const parsedJson: unknown = JSON.parse(manifestRaw);
    const manifest = ReleaseManifestSchema.parse(parsedJson);

    const safeAssets: Partial<Record<ReleaseTarget, { readonly key: string }>> = {};
    for (const target of RELEASE_TARGETS) {
      const asset = manifest.assets[target];
      if (!asset) continue;
      if (!isSafeReleaseKey(asset.key, this.prefix)) {
        throw new Error(`Unsafe release asset key for ${target}: ${asset.key}`);
      }
      safeAssets[target] = { key: asset.key };
    }

    this.cache = {
      manifestRaw,
      signature,
      assets: safeAssets,
      fetchedAtMs: nowMs,
    };
    return this.cache;
  }

  async getLatestRelease(target?: ReleaseTarget): Promise<LatestReleaseResponse | null> {
    const loaded = await this.loadManifest();
    if (!loaded) {
      return null;
    }

    const nowMs = this.nowFn();
    const nowDate = new Date(nowMs);
    const expiresSec = this.config.presignExpiresInSeconds;
    const downloadUrls: Partial<Record<ReleaseTarget, string>> = {};
    const targetsToSign: readonly ReleaseTarget[] = target ? [target] : RELEASE_TARGETS;

    for (const t of targetsToSign) {
      const asset = loaded.assets[t];
      if (!asset) continue;
      downloadUrls[t] = presignS3GetUrl({
        endpoint: this.config.endpoint,
        bucket: this.config.bucket,
        region: this.config.region,
        key: asset.key,
        accessKeyId: this.config.accessKeyId,
        secretAccessKey: this.config.secretAccessKey,
        expiresInSeconds: expiresSec,
        forcePathStyle: this.config.forcePathStyle ?? false,
        now: nowDate,
      });
    }

    return {
      manifestRaw: loaded.manifestRaw,
      signature: loaded.signature,
      downloadUrls,
      expiresAt: new Date(nowMs + expiresSec * 1000).toISOString(),
    };
  }
}
