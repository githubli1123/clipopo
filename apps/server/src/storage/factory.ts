import type { CloudBlobStoragePort } from '@clipopo/core';
import type { ServerEnv } from '../env.js';
import { LocalCloudBlobStorage } from './local-blob-storage.js';
import { S3CloudBlobStorage } from './s3-blob-storage.js';

export function createCloudBlobStorage(env: ServerEnv): CloudBlobStoragePort {
  if (env.blobStorageDriver === 's3') {
    if (!env.s3Bucket || !env.s3AccessKeyId || !env.s3SecretAccessKey) {
      throw new Error(
        'BLOB_STORAGE_DRIVER=s3 requires S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY',
      );
    }
    return new S3CloudBlobStorage({
      endpoint: env.s3Endpoint,
      bucket: env.s3Bucket,
      region: env.s3Region,
      accessKeyId: env.s3AccessKeyId,
      secretAccessKey: env.s3SecretAccessKey,
      forcePathStyle: env.s3ForcePathStyle,
    });
  }

  return new LocalCloudBlobStorage(env.blobLocalDir);
}
