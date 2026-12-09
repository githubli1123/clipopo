import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { CloudBlobObject, CloudBlobStoragePort } from '@clipopo/core';
import { createAppError, err, ok, type AppError, type Result } from '@clipopo/shared';

function sanitizeStorageKey(storageKey: string): string | null {
  const normalized = storageKey.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('..') || normalized.includes('\0')) {
    return null;
  }
  return normalized;
}

function resolveSafePath(rootDir: string, storageKey: string): string | null {
  const safeKey = sanitizeStorageKey(storageKey);
  if (!safeKey) {
    return null;
  }
  const absRoot = resolve(rootDir);
  const absTarget = resolve(absRoot, safeKey);
  if (!absTarget.startsWith(absRoot)) {
    return null;
  }
  return absTarget;
}

export class LocalCloudBlobStorage implements CloudBlobStoragePort {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = resolve(rootDir);
  }

  async put(
    storageKey: string,
    data: Uint8Array,
    mimeType: string,
  ): Promise<Result<void, AppError>> {
    const absPath = resolveSafePath(this.rootDir, storageKey);
    if (!absPath) {
      return err(createAppError('INVALID_INPUT', 'Invalid blob storage key', { retryable: false }));
    }
    const metaPath = `${absPath}.meta.json`;
    const tmpData = join(dirname(absPath), `.tmp-${randomUUID()}`);
    const tmpMeta = join(dirname(absPath), `.tmp-${randomUUID()}.json`);
    try {
      await mkdir(dirname(absPath), { recursive: true });
      await writeFile(tmpData, data);
      await rename(tmpData, absPath);
      await writeFile(tmpMeta, JSON.stringify({ mimeType }), 'utf8');
      await rename(tmpMeta, metaPath);
      return ok(undefined);
    } catch (error: unknown) {
      await rm(tmpData, { force: true }).catch(() => undefined);
      await rm(tmpMeta, { force: true }).catch(() => undefined);
      return err(
        createAppError('STORAGE_IO_ERROR', 'Failed to write blob to local storage', {
          retryable: true,
          cause: error,
        }),
      );
    }
  }

  async get(storageKey: string): Promise<Result<CloudBlobObject, AppError>> {
    const absPath = resolveSafePath(this.rootDir, storageKey);
    if (!absPath) {
      return err(createAppError('INVALID_INPUT', 'Invalid blob storage key', { retryable: false }));
    }
    try {
      const data = await readFile(absPath);
      let mimeType = 'application/octet-stream';
      try {
        const rawMeta = await readFile(`${absPath}.meta.json`, 'utf8');
        const parsed = JSON.parse(rawMeta) as { mimeType?: unknown };
        if (typeof parsed.mimeType === 'string' && parsed.mimeType) {
          mimeType = parsed.mimeType;
        }
      } catch {
        // Fallback to application/octet-stream if sidecar missing
      }
      return ok({ data: new Uint8Array(data), mimeType });
    } catch (error: unknown) {
      const code = (error as { code?: string }).code;
      if (code === 'ENOENT') {
        return err(createAppError('NOT_FOUND', 'Blob not found', { retryable: false }));
      }
      return err(
        createAppError('STORAGE_IO_ERROR', 'Failed to read blob from local storage', {
          retryable: true,
          cause: error,
        }),
      );
    }
  }

  async exists(storageKey: string): Promise<Result<boolean, AppError>> {
    const absPath = resolveSafePath(this.rootDir, storageKey);
    if (!absPath) {
      return err(createAppError('INVALID_INPUT', 'Invalid blob storage key', { retryable: false }));
    }
    try {
      await stat(absPath);
      return ok(true);
    } catch (error: unknown) {
      if ((error as { code?: string }).code === 'ENOENT') {
        return ok(false);
      }
      return err(
        createAppError('STORAGE_IO_ERROR', 'Failed to stat blob in local storage', {
          retryable: true,
          cause: error,
        }),
      );
    }
  }

  async remove(storageKey: string): Promise<Result<void, AppError>> {
    const absPath = resolveSafePath(this.rootDir, storageKey);
    if (!absPath) {
      return err(createAppError('INVALID_INPUT', 'Invalid blob storage key', { retryable: false }));
    }
    try {
      await rm(absPath, { force: true });
      await rm(`${absPath}.meta.json`, { force: true });
      return ok(undefined);
    } catch (error: unknown) {
      return err(
        createAppError('STORAGE_IO_ERROR', 'Failed to remove blob from local storage', {
          retryable: true,
          cause: error,
        }),
      );
    }
  }
}
