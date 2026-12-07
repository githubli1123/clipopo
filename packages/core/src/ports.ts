import type { AppError, BlobDescriptor, BlobHash, BlobIngestSource, Result } from '@clipopo/shared';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export type LogContext = Readonly<Record<string, unknown>>;

export interface LoggerPort {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
  fatal(message: string, context?: LogContext): void;
  child(bindings: LogContext): LoggerPort;
}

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
