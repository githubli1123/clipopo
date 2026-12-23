import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, type ReadStream, type WriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { BlobPort, BlobReadRange } from '@clipopo/core';
import {
  BlobHashHexSchema,
  createAppError,
  err,
  ok,
  type AppError,
  type BlobDescriptor,
  type BlobHash,
  type BlobIngestSource,
  type Result,
} from '@clipopo/shared';
import type { LocalStore } from '../db/local-store.js';
import { guessMimeFromPath } from './mime.js';

async function writeChunk(stream: NodeJS.WritableStream, chunk: Uint8Array): Promise<void> {
  if (stream.write(chunk)) {
    return;
  }
  await new Promise<void>((resolveDrain, rejectDrain) => {
    const onDrain = (): void => {
      cleanup();
      resolveDrain();
    };
    const onError = (error: Error): void => {
      cleanup();
      rejectDrain(error);
    };
    const cleanup = (): void => {
      stream.off('drain', onDrain);
      stream.off('error', onError);
    };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}

async function finishStream(stream: NodeJS.WritableStream): Promise<void> {
  await new Promise<void>((resolveFinish, rejectFinish) => {
    stream.once('finish', () => resolveFinish());
    stream.once('error', (error: Error) => rejectFinish(error));
    stream.end();
  });
}

interface ClosableStream {
  readonly closed: boolean;
  readonly destroyed: boolean;
  once(event: 'close' | 'error', listener: () => void): this;
  off(event: 'close' | 'error', listener: () => void): this;
  destroy(): unknown;
}

async function closeStreamQuietly(stream: ClosableStream | null): Promise<void> {
  if (!stream || stream.closed) {
    return;
  }
  await new Promise<void>((resolveClose) => {
    const onClose = (): void => {
      resolveClose();
    };
    stream.once('error', () => {
      // Ignore secondary errors while tearing down an aborted stream
    });
    stream.once('close', onClose);
    stream.destroy();
    if (stream.destroyed && stream.closed) {
      stream.off('close', onClose);
      resolveClose();
    }
  });
}

function isRenameCollisionError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'EEXIST' || code === 'EPERM' || code === 'EACCES';
}

export function toByteStream(data: Uint8Array): AsyncIterable<Uint8Array> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
      let done = false;
      return {
        next(): Promise<IteratorResult<Uint8Array>> {
          if (done) {
            return Promise.resolve({ done: true, value: undefined });
          }
          done = true;
          return Promise.resolve({ done: false, value: data });
        },
      };
    },
  };
}

export class CasBlobStore implements BlobPort {
  private readonly rootDir: string;

  constructor(
    rootDir: string,
    private readonly localStore: LocalStore,
  ) {
    this.rootDir = resolve(rootDir);
  }

  private resolveBlobPath(hash: string): string | null {
    const parsed = BlobHashHexSchema.safeParse(hash);
    if (!parsed.success) {
      return null;
    }
    const hex = parsed.data.toLowerCase();
    return join(this.rootDir, hex.slice(0, 2), hex);
  }

  async getExistingBlobFilePath(hash: string): Promise<string | null> {
    const filePath = this.resolveBlobPath(hash);
    if (!filePath) {
      return null;
    }
    try {
      const info = await stat(filePath);
      return info.isFile() ? filePath : null;
    } catch {
      return null;
    }
  }

  async ingest(source: BlobIngestSource): Promise<Result<BlobDescriptor, AppError>> {
    const tmpPath = join(this.rootDir, `.tmp-${randomUUID()}`);
    const mimeType =
      source.kind === 'byte_stream'
        ? source.mimeType
        : (source.mimeType ?? guessMimeFromPath(source.path));

    let writer: WriteStream | null = null;
    let fileReader: ReadStream | null = null;

    try {
      await mkdir(this.rootDir, { recursive: true });
      const hasher = createHash('sha256');
      let byteSize = 0;
      writer = createWriteStream(tmpPath);

      let byteSource: AsyncIterable<Uint8Array>;
      if (source.kind === 'byte_stream') {
        byteSource = source.stream;
      } else {
        fileReader = createReadStream(source.path);
        byteSource = fileReader as AsyncIterable<Uint8Array>;
      }

      for await (const chunk of byteSource) {
        const buf = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        byteSize += buf.byteLength;
        hasher.update(buf);
        await writeChunk(writer, buf);
      }
      await finishStream(writer);
      writer = null;
      fileReader = null;

      const hash = hasher.digest('hex') as BlobHash;
      const finalPath = join(this.rootDir, hash.slice(0, 2), hash);
      await mkdir(dirname(finalPath), { recursive: true });

      const alreadyOnDisk = await stat(finalPath)
        .then(() => true)
        .catch(() => false);
      if (alreadyOnDisk) {
        await rm(tmpPath, { force: true });
      } else {
        try {
          await rename(tmpPath, finalPath);
        } catch (renameErr: unknown) {
          const racedExists =
            isRenameCollisionError(renameErr) &&
            (await stat(finalPath)
              .then((s) => s.isFile())
              .catch(() => false));
          if (!racedExists) {
            throw renameErr;
          }
          await rm(tmpPath, { force: true }).catch(() => undefined);
        }
      }

      this.localStore.recordBlob({
        hash,
        byteSize,
        mimeType,
        createdAt: new Date().toISOString(),
      });

      return ok({ hash, byteSize, mimeType });
    } catch (error: unknown) {
      await closeStreamQuietly(writer);
      await closeStreamQuietly(fileReader);
      await rm(tmpPath, { force: true }).catch(() => undefined);
      return err(
        createAppError('STORAGE_IO_ERROR', 'Failed to ingest blob into CAS store', {
          retryable: true,
          cause: error,
        }),
      );
    }
  }

  async has(hash: BlobHash): Promise<Result<boolean, AppError>> {
    const blobPath = this.resolveBlobPath(hash);
    if (!blobPath) {
      return err(createAppError('INVALID_INPUT', 'Invalid sha256 blob hash', { retryable: false }));
    }
    try {
      await stat(blobPath);
      return ok(true);
    } catch (error: unknown) {
      if ((error as { code?: string }).code === 'ENOENT') {
        return ok(false);
      }
      return err(
        createAppError('STORAGE_IO_ERROR', 'Failed to stat CAS blob', {
          retryable: true,
          cause: error,
        }),
      );
    }
  }

  async openStream(
    hash: BlobHash,
    range?: BlobReadRange,
  ): Promise<Result<AsyncIterable<Uint8Array>, AppError>> {
    const blobPath = this.resolveBlobPath(hash);
    if (!blobPath) {
      return err(createAppError('INVALID_INPUT', 'Invalid sha256 blob hash', { retryable: false }));
    }
    try {
      await stat(blobPath);
      const stream = createReadStream(blobPath, {
        start: range?.start,
        end: range?.endInclusive,
      });
      return ok(stream as AsyncIterable<Uint8Array>);
    } catch (error: unknown) {
      if ((error as { code?: string }).code === 'ENOENT') {
        return err(createAppError('NOT_FOUND', 'Blob not found', { retryable: false }));
      }
      return err(
        createAppError('STORAGE_IO_ERROR', 'Failed to open CAS blob stream', {
          retryable: true,
          cause: error,
        }),
      );
    }
  }

  async getBlobStat(
    hash: string,
  ): Promise<{ readonly byteSize: number; readonly mimeType: string } | null> {
    const blobPath = this.resolveBlobPath(hash);
    if (!blobPath) {
      return null;
    }
    try {
      const info = await stat(blobPath);
      if (!info.isFile()) {
        return null;
      }
      const meta = this.localStore.getBlobMeta(hash);
      return {
        byteSize: info.size,
        mimeType: meta?.mimeType ?? 'application/octet-stream',
      };
    } catch {
      return null;
    }
  }

  async getBlobSize(hash: string): Promise<number | null> {
    return (await this.getBlobStat(hash))?.byteSize ?? null;
  }

  async readBytes(
    hash: string,
  ): Promise<{ readonly data: Uint8Array; readonly mimeType: string } | null> {
    const blobPath = this.resolveBlobPath(hash);
    if (!blobPath) {
      return null;
    }
    try {
      const data = await readFile(blobPath);
      const meta = this.localStore.getBlobMeta(hash);
      return {
        data: new Uint8Array(data),
        mimeType: meta?.mimeType ?? 'application/octet-stream',
      };
    } catch {
      return null;
    }
  }

  async remove(hash: BlobHash): Promise<Result<void, AppError>> {
    const blobPath = this.resolveBlobPath(hash);
    if (!blobPath) {
      return err(createAppError('INVALID_INPUT', 'Invalid sha256 blob hash', { retryable: false }));
    }
    try {
      await rm(blobPath, { force: true });
      this.localStore.removeBlobMeta(hash);
      return ok(undefined);
    } catch (error: unknown) {
      return err(
        createAppError('STORAGE_IO_ERROR', 'Failed to remove CAS blob', {
          retryable: true,
          cause: error,
        }),
      );
    }
  }

  async cleanupStaleTempFiles(
    maxAgeMs: number,
    nowMs = Date.now(),
  ): Promise<{ readonly removedCount: number; readonly freedBytes: number }> {
    let entries: string[];
    try {
      entries = await readdir(this.rootDir);
    } catch {
      return { removedCount: 0, freedBytes: 0 };
    }
    let removedCount = 0;
    let freedBytes = 0;
    for (const name of entries) {
      if (!name.startsWith('.tmp-')) {
        continue;
      }
      const fullPath = join(this.rootDir, name);
      try {
        const info = await stat(fullPath);
        if (!info.isFile()) continue;
        if (maxAgeMs > 0 && nowMs - info.mtimeMs < maxAgeMs) continue;
        await rm(fullPath, { force: true });
        removedCount += 1;
        freedBytes += info.size;
      } catch {
        // Ignore files removed concurrently during GC
      }
    }
    return { removedCount, freedBytes };
  }
}
