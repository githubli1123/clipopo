import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { CloudBlobObject, CloudBlobStoragePort } from '@clipopo/core';
import { createAppError, err, ok, type AppError, type Result } from '@clipopo/shared';

export interface S3StorageConfig {
  readonly endpoint?: string;
  readonly bucket: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle?: boolean;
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

export class S3CloudBlobStorage implements CloudBlobStoragePort {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3StorageConfig) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: config.forcePathStyle ?? Boolean(config.endpoint),
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  async put(
    storageKey: string,
    data: Uint8Array,
    mimeType: string,
  ): Promise<Result<void, AppError>> {
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: storageKey,
          Body: data,
          ContentType: mimeType,
        }),
      );
      return ok(undefined);
    } catch (error: unknown) {
      return err(
        createAppError('STORAGE_IO_ERROR', 'Failed to upload blob to S3 storage', {
          retryable: true,
          cause: error,
        }),
      );
    }
  }

  async get(storageKey: string): Promise<Result<CloudBlobObject, AppError>> {
    try {
      const response = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: storageKey,
        }),
      );
      if (!response.Body) {
        return err(createAppError('NOT_FOUND', 'Blob body missing', { retryable: false }));
      }
      const bytes = await response.Body.transformToByteArray();
      return ok({
        data: bytes,
        mimeType: response.ContentType ?? 'application/octet-stream',
      });
    } catch (error: unknown) {
      if (isNotFoundS3Error(error)) {
        return err(createAppError('NOT_FOUND', 'Blob not found', { retryable: false }));
      }
      return err(
        createAppError('STORAGE_IO_ERROR', 'Failed to fetch blob from S3 storage', {
          retryable: true,
          cause: error,
        }),
      );
    }
  }

  async exists(storageKey: string): Promise<Result<boolean, AppError>> {
    try {
      await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: storageKey,
        }),
      );
      return ok(true);
    } catch (error: unknown) {
      if (isNotFoundS3Error(error)) {
        return ok(false);
      }
      return err(
        createAppError('STORAGE_IO_ERROR', 'Failed to check blob in S3 storage', {
          retryable: true,
          cause: error,
        }),
      );
    }
  }

  async remove(storageKey: string): Promise<Result<void, AppError>> {
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: storageKey,
        }),
      );
      return ok(undefined);
    } catch (error: unknown) {
      return err(
        createAppError('STORAGE_IO_ERROR', 'Failed to delete blob from S3 storage', {
          retryable: true,
          cause: error,
        }),
      );
    }
  }
}
