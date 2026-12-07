import type { AppError, BlobDescriptor, BlobHash, BlobIngestSource, Result } from '@clipopo/shared';

export interface ClockPort {
  nowIso(): string;
  nowMs(): number;
}

export interface IdGeneratorPort {
  nextId(): string;
}

export interface BlobReadRange {
  readonly start: number;
  readonly endInclusive?: number;
}

export interface BlobPort {
  ingest(source: BlobIngestSource): Promise<Result<BlobDescriptor, AppError>>;
  has(hash: BlobHash): Promise<Result<boolean, AppError>>;
  openStream(
    hash: BlobHash,
    range?: BlobReadRange,
  ): Promise<Result<AsyncIterable<Uint8Array>, AppError>>;
  remove(hash: BlobHash): Promise<Result<void, AppError>>;
}
