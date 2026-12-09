import { buildSystemHealth, type ClockPort, type LoggerPort } from '@clipopo/core';
import {
  ClientErrorReportSchema,
  EmptyIpcInputSchema,
  IPC_CHANNELS,
  type Ack,
} from '../shared/ipc.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';

const systemClock: ClockPort = {
  nowIso: () => new Date().toISOString(),
  nowMs: () => Date.now(),
};

export function registerIpcHandlers(logger: LoggerPort): void {
  registerSafeIpcHandler({
    channel: IPC_CHANNELS.SYSTEM_HEALTH,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => buildSystemHealth('desktop', systemClock),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.LOG_CLIENT_ERROR,
    logger,
    inputSchema: ClientErrorReportSchema,
    handler: ({ input, logger: reqLogger }): Ack => {
      reqLogger.error('renderer error reported', {
        source: input.source,
        errorMessage: input.message,
        stack: input.stack,
        componentStack: input.componentStack,
      });
      return { accepted: true };
    },
  });
}
