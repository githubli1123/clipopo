import { randomUUID } from 'node:crypto';
import type { LoggerPort } from '@clipopo/core';
import {
  DIAGNOSTIC_FINGERPRINT_COOLDOWN_MS,
  type ClipTraceRecord,
  type CloudDiagnosticOutcome,
  type CloudDiagnosticTaskKind,
  type DevicePlatform,
  type DiagnosticReportUploadRequest,
} from '@clipopo/shared';
import { workspaceKey } from '../db/workspace.js';
import type { LocalStore } from '../db/local-store.js';
import type { CloudApiClient } from '../sync/cloud-client.js';
import type { ClipTraceRecorder } from './trace-recorder.js';

const KV_UPLOAD_ENABLED = 'diagnostics_upload_enabled';
const KV_COOLDOWNS = 'diagnostics_cooldowns_v1';
const KV_PENDING_QUEUE = 'diagnostics_pending_v1';
const MAX_COOLDOWN_ENTRIES = 100;
const MAX_PENDING_UPLOADS = 10;

interface PendingUploadEntry {
  readonly traceId: string;
  readonly clientReportId: string;
  readonly fingerprint: string;
  readonly queuedAt: number;
}

export interface DiagnosticUploadServiceDeps {
  readonly localStore: Pick<LocalStore, 'getKv' | 'setKv' | 'getAuthSession' | 'workspaceSignal'>;
  readonly recorder: Pick<ClipTraceRecorder, 'findTrace' | 'readUploadBundle'>;
  readonly cloudClient: Pick<CloudApiClient, 'uploadDiagnosticReport'>;
  readonly logger: LoggerPort;
  readonly appVersion: string;
  readonly platform?: DevicePlatform;
  readonly nowMs?: () => number;
}

function detectPlatform(): DevicePlatform {
  if (process.platform === 'darwin') return 'desktop_mac';
  if (process.platform === 'linux') return 'desktop_linux';
  return 'desktop_win';
}

function isCloudEligibleTaskKind(
  kind: ClipTraceRecord['taskKind'],
): kind is CloudDiagnosticTaskKind {
  return kind !== 'local_video';
}

function isCloudEligibleOutcome(
  outcome: ClipTraceRecord['outcome'],
): outcome is CloudDiagnosticOutcome {
  return outcome === 'failed' || outcome === 'degraded';
}

export class DiagnosticUploadService {
  private readonly platform: DevicePlatform;
  private readonly nowMs: () => number;
  private activeFlush: Promise<number> | null = null;

  constructor(private readonly deps: DiagnosticUploadServiceDeps) {
    this.platform = deps.platform ?? detectPlatform();
    this.nowMs = deps.nowMs ?? (() => Date.now());
  }

  isUploadEnabled(): boolean {
    const raw = this.deps.localStore.getKv(KV_UPLOAD_ENABLED);
    return raw !== 'false';
  }

  setUploadEnabled(enabled: boolean): void {
    this.deps.localStore.setKv(KV_UPLOAD_ENABLED, enabled ? 'true' : 'false');
    if (!enabled) {
      this.clearPending();
    }
  }

  getPendingCount(): number {
    return this.readPendingQueue().length;
  }

  clearPending(): void {
    this.writePendingQueue([]);
  }

  enqueueIfEligible(record: ClipTraceRecord): boolean {
    if (!this.isUploadEnabled()) return false;
    if (record.syncPolicyEffective !== 'cloud_sync') return false;
    if (!isCloudEligibleTaskKind(record.taskKind)) return false;
    if (!isCloudEligibleOutcome(record.outcome)) return false;
    if (!this.deps.localStore.getAuthSession()) return false;
    if (this.isOnCooldown(record.fingerprint)) return false;

    const queue = this.readPendingQueue();
    if (queue.some((q) => q.traceId === record.traceId || q.fingerprint === record.fingerprint)) {
      return false;
    }

    const next: PendingUploadEntry[] = [
      ...queue,
      {
        traceId: record.traceId,
        clientReportId: randomUUID(),
        fingerprint: record.fingerprint,
        queuedAt: this.nowMs(),
      },
    ].slice(-MAX_PENDING_UPLOADS);
    this.writePendingQueue(next);
    void this.flushPending();
    return true;
  }

  flushPending(): Promise<number> {
    if (this.activeFlush) {
      return this.activeFlush;
    }
    if (!this.isUploadEnabled()) {
      return Promise.resolve(0);
    }
    if (!this.deps.localStore.getAuthSession()) {
      return Promise.resolve(0);
    }

    this.activeFlush = this.executeFlush().finally(() => {
      this.activeFlush = null;
    });
    return this.activeFlush;
  }

  private async executeFlush(): Promise<number> {
    const session = this.deps.localStore.getAuthSession();
    if (!session) return 0;

    const scope = this.deps.localStore.workspaceSignal;
    let uploaded = 0;
    const queue = this.readPendingQueue();
    if (queue.length === 0) return 0;

    const remaining: PendingUploadEntry[] = [];
    for (const item of queue) {
      if (!this.isUploadEnabled()) break;
      if (this.isOnCooldown(item.fingerprint)) continue;

      const found = await this.deps.recorder.findTrace({ traceId: item.traceId });
      if (scope.aborted || !this.isUploadEnabled()) return uploaded;
      if (!found) continue;
      const { record } = found;
      if (
        record.syncPolicyEffective !== 'cloud_sync' ||
        !isCloudEligibleTaskKind(record.taskKind) ||
        !isCloudEligibleOutcome(record.outcome)
      ) {
        continue;
      }

      const bundle = await this.deps.recorder.readUploadBundle(record.traceId);
      if (scope.aborted || !this.isUploadEnabled()) return uploaded;
      const reqBody: DiagnosticReportUploadRequest = {
        clientReportId: item.clientReportId,
        fingerprint: record.fingerprint,
        taskKind: record.taskKind,
        outcome: record.outcome,
        domain: record.domain,
        sanitizedUrl: record.finalUrl || record.inputUrl || `https://${record.domain}/`,
        failedStage: record.failedStage ?? 'unknown',
        errorCode: record.errorCode ?? (record.outcome === 'degraded' ? 'DEGRADED' : 'FAILED'),
        errorMessage: record.errorMessage ?? '剪藏异常',
        degradedReasons: record.degradedReasons,
        clipRule: record.clipRule,
        platform: this.platform,
        appVersion: this.deps.appVersion,
        occurredAt: record.finishedAt,
        trace: record,
        ...(bundle
          ? {
              bundleGzipBase64: bundle.bundleGzipBase64,
              bundleSha256: bundle.bundleSha256,
            }
          : {}),
      };

      const res = await this.deps.cloudClient.uploadDiagnosticReport(session, reqBody);
      if (scope.aborted || !this.isUploadEnabled()) return uploaded;
      if (res.ok) {
        uploaded += 1;
        this.markCooldown(record.fingerprint);
        this.deps.logger.info('uploaded clip failure report', {
          traceId: record.traceId,
          reportId: res.value.reportId,
          deduplicated: res.value.deduplicated,
        });
      } else if (res.error.retryable) {
        remaining.push(item);
      } else {
        this.deps.logger.warn('dropped non-retryable diagnostic upload', {
          traceId: record.traceId,
          code: res.error.code,
          message: res.error.message,
        });
      }
    }

    const processed = new Set(queue.map((item) => item.traceId));
    this.writePendingQueue([
      ...remaining,
      ...this.readPendingQueue().filter((item) => !processed.has(item.traceId)),
    ]);
    return uploaded;
  }

  private readCooldowns(): Record<string, number> {
    const raw = this.deps.localStore.getKv(
      workspaceKey(KV_COOLDOWNS, this.deps.localStore.getAuthSession()),
    );
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object') return {};
      const out: Record<string, number> = {};
      const cutoff = this.nowMs() - DIAGNOSTIC_FINGERPRINT_COOLDOWN_MS;
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v) && v > cutoff) {
          out[k] = v;
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  private isOnCooldown(fingerprint: string): boolean {
    const map = this.readCooldowns();
    const last = map[fingerprint];
    return typeof last === 'number' && this.nowMs() - last < DIAGNOSTIC_FINGERPRINT_COOLDOWN_MS;
  }

  private markCooldown(fingerprint: string): void {
    const map = this.readCooldowns();
    map[fingerprint] = this.nowMs();
    const entries = Object.entries(map)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_COOLDOWN_ENTRIES);
    this.deps.localStore.setKv(
      workspaceKey(KV_COOLDOWNS, this.deps.localStore.getAuthSession()),
      JSON.stringify(Object.fromEntries(entries)),
    );
  }

  private readPendingQueue(): PendingUploadEntry[] {
    const raw = this.deps.localStore.getKv(
      workspaceKey(KV_PENDING_QUEUE, this.deps.localStore.getAuthSession()),
    );
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item): item is PendingUploadEntry =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as PendingUploadEntry).traceId === 'string' &&
          typeof (item as PendingUploadEntry).clientReportId === 'string' &&
          typeof (item as PendingUploadEntry).fingerprint === 'string',
      );
    } catch {
      return [];
    }
  }

  private writePendingQueue(entries: readonly PendingUploadEntry[]): void {
    this.deps.localStore.setKv(
      workspaceKey(KV_PENDING_QUEUE, this.deps.localStore.getAuthSession()),
      JSON.stringify(entries),
    );
  }
}
