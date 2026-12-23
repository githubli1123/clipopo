import { mkdir } from 'node:fs/promises';
import type { LoggerPort } from '@clipopo/core';
import { shell } from 'electron';
import {
  DiagnosticsOpenDirInputSchema,
  DiagnosticsSetUploadInputSchema,
  DiagnosticsTraceQuerySchema,
  EmptyIpcInputSchema,
  IPC_CHANNELS,
  type Ack,
  type DiagnosticsClearResult,
  type DiagnosticsStatusDto,
} from '../shared/ipc.js';
import type { DiagnosticsSubsystem } from './diagnostics/diagnostics-subsystem.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';

async function buildStatus(diagnostics: DiagnosticsSubsystem): Promise<DiagnosticsStatusDto> {
  const stats = await diagnostics.recorder.getStats();
  return {
    uploadEnabled: diagnostics.uploader.isUploadEnabled(),
    traceCount: stats.traceCount,
    totalBytes: stats.totalBytes,
    maxBytes: stats.maxBytes,
    pendingUploads: diagnostics.uploader.getPendingCount(),
    rootDir: stats.rootDir,
  };
}

export function registerDiagnosticsHandlers(deps: {
  readonly logger: LoggerPort;
  readonly diagnostics: DiagnosticsSubsystem;
}): void {
  const { logger, diagnostics } = deps;

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DIAGNOSTICS_GET_STATUS,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => buildStatus(diagnostics),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DIAGNOSTICS_SET_UPLOAD,
    logger,
    inputSchema: DiagnosticsSetUploadInputSchema,
    handler: async ({ input }) => {
      diagnostics.uploader.setUploadEnabled(input.uploadEnabled);
      return buildStatus(diagnostics);
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DIAGNOSTICS_GET_TRACE,
    logger,
    inputSchema: DiagnosticsTraceQuerySchema,
    handler: async ({ input }) => {
      const found = await diagnostics.recorder.findTrace(input);
      return found ? found.record : null;
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DIAGNOSTICS_OPEN_DIR,
    logger,
    inputSchema: DiagnosticsOpenDirInputSchema,
    handler: async ({ input }): Promise<Ack> => {
      let targetDir = diagnostics.recorder.rootDir;
      if (input && (input.traceId || input.taskId || input.documentId)) {
        const found = await diagnostics.recorder.findTrace(input);
        if (found) {
          targetDir = found.traceDir;
        }
      }
      await mkdir(targetDir, { recursive: true }).catch(() => undefined);
      await shell.openPath(targetDir);
      return { accepted: true };
    },
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.DIAGNOSTICS_CLEAR,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: async (): Promise<DiagnosticsClearResult> => {
      diagnostics.uploader.clearPending();
      return diagnostics.recorder.clearAll();
    },
  });
}
