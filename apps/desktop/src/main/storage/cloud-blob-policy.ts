import type { AppError } from '@clipopo/shared';

export type BlobResolveSource = 'protocol' | 'backfill';

export type BlobResolveFailureReason =
  | 'unauthenticated'
  | 'not_cloud_sync_referenced'
  | 'cooldown_active'
  | 'remote_not_found'
  | 'auth_expired'
  | 'forbidden'
  | 'rate_limited'
  | 'network_error'
  | 'storage_error';

export type CooldownReason = Exclude<
  BlobResolveFailureReason,
  'unauthenticated' | 'not_cloud_sync_referenced' | 'cooldown_active'
>;

export type BlobResolveOutcome =
  | {
      readonly ok: true;
      readonly source: 'local' | 'cloud';
      readonly deduplicated: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: BlobResolveFailureReason;
      readonly retryable: boolean;
      readonly status: 404 | 503;
      readonly message: string;
    };

export interface BlobBackfillSummary {
  readonly scannedDocs: number;
  readonly missingFound: number;
  readonly attempted: number;
  readonly recovered: number;
  readonly skippedCooldown: number;
  readonly failed: number;
  readonly mirroredDocs: number;
}

export interface CooldownEntry {
  readonly reason: CooldownReason;
  readonly retryable: boolean;
  readonly status: 404 | 503;
  readonly untilMs: number;
}

export const DEFAULT_BLOB_COOLDOWNS: Record<CooldownReason, number> = {
  remote_not_found: 5 * 60_000,
  forbidden: 5 * 60_000,
  auth_expired: 60_000,
  rate_limited: 30_000,
  network_error: 15_000,
  storage_error: 15_000,
};

export const EMPTY_BACKFILL_SUMMARY: BlobBackfillSummary = {
  scannedDocs: 0,
  missingFound: 0,
  attempted: 0,
  recovered: 0,
  skippedCooldown: 0,
  failed: 0,
  mirroredDocs: 0,
};

export function mapBlobDownloadError(error: AppError): {
  readonly reason: CooldownReason;
  readonly status: 404 | 503;
  readonly retryable: boolean;
} {
  switch (error.code) {
    case 'NOT_FOUND':
      return { reason: 'remote_not_found', status: 404, retryable: false };
    case 'UNAUTHORIZED':
      return { reason: 'auth_expired', status: 503, retryable: true };
    case 'FORBIDDEN':
      return { reason: 'forbidden', status: 404, retryable: false };
    case 'RATE_LIMITED':
      return { reason: 'rate_limited', status: 503, retryable: true };
    case 'CONFLICT':
    case 'INTERNAL_ERROR':
    case 'INVALID_INPUT':
    case 'STORAGE_IO_ERROR':
      return { reason: 'network_error', status: 503, retryable: true };
  }
}

export class AsyncSemaphore {
  private active = 0;
  private readonly waitQueue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  async acquire(): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waitQueue.push(resolve);
    });
    this.active += 1;
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waitQueue.shift();
    if (next) {
      next();
    }
  }
}
