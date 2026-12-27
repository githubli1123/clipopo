import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import {
  resolveEffectiveSyncPolicy,
  type AppError,
  type ClipTraceRecord,
  type Result,
} from '@clipopo/shared';
import type { VideoJobDto } from '../../shared/ipc.js';
import type { LocalStore } from '../db/local-store.js';
import type { LocalDocument } from '../db/types.js';
import type { CloudApiClient } from '../sync/cloud-client.js';
import { DiagnosticUploadService } from './diagnostic-uploader.js';
import { createClipTraceRecorder, type ClipTraceRecorder } from './trace-recorder.js';
import { buildVideoClipTraceRecord } from './video-trace-analyzer.js';

export interface DiagnosticsSubsystem {
  readonly recorder: ClipTraceRecorder;
  readonly uploader: DiagnosticUploadService;
  handleArticleTraceRecorded(record: ClipTraceRecord): void;
  handleVideoJobFinished(event: {
    readonly job: VideoJobDto;
    readonly result: Result<LocalDocument, AppError>;
    readonly durationMs: number;
    readonly canceled: boolean;
  }): void;
  scheduleStartupMaintenance(): void;
  dispose(): void;
}

export function createDiagnosticsSubsystem(deps: {
  readonly userDataDir: string;
  readonly localStore: LocalStore;
  readonly cloudClient: CloudApiClient;
  readonly logger: LoggerPort;
  readonly appVersion: string;
  readonly forceFullDump?: boolean;
}): DiagnosticsSubsystem {
  const recorder = createClipTraceRecorder({
    rootDir: join(deps.userDataDir, 'clip-traces'),
    logger: deps.logger,
    forceFullDump: deps.forceFullDump,
  });

  const uploader = new DiagnosticUploadService({
    localStore: deps.localStore,
    recorder,
    cloudClient: deps.cloudClient,
    logger: deps.logger,
    appVersion: deps.appVersion,
  });

  let maintenanceTimer: NodeJS.Timeout | null = null;

  return {
    recorder,
    uploader,

    handleArticleTraceRecorded(record: ClipTraceRecord): void {
      uploader.enqueueIfEligible(record);
    },

    handleVideoJobFinished(event): void {
      const scope = deps.localStore.workspaceSignal;
      const policy = event.job.docId
        ? (deps.localStore.getDocument(event.job.docId)?.syncPolicy ?? 'local_only')
        : event.job.syncPolicy;
      const effectivePolicy = resolveEffectiveSyncPolicy(
        policy,
        deps.localStore.getDefaultSyncPolicy(),
      );
      const record = buildVideoClipTraceRecord({
        job: event.job,
        result: event.result,
        effectivePolicy,
        durationMs: event.durationMs,
        canceled: event.canceled,
      });
      void recorder.record({ record }).then((saved) => {
        if (saved && !scope.aborted) {
          uploader.enqueueIfEligible(saved.record);
        }
      });
    },

    scheduleStartupMaintenance(): void {
      if (maintenanceTimer) return;
      maintenanceTimer = setTimeout(() => {
        maintenanceTimer = null;
        void recorder.pruneNow().catch(() => undefined);
        void uploader.flushPending().catch(() => undefined);
      }, 20_000);
      maintenanceTimer.unref();
    },

    dispose(): void {
      if (maintenanceTimer) {
        clearTimeout(maintenanceTimer);
        maintenanceTimer = null;
      }
    },
  };
}
