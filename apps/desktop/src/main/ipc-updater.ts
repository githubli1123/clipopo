import type { LoggerPort } from '@clipopo/core';
import { throwAppError } from '@clipopo/shared';
import { EmptyIpcInputSchema, IPC_CHANNELS } from '../shared/ipc.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';
import type { UpdateService } from './updater/update-service.js';

export function registerUpdaterHandlers(deps: {
  readonly logger: LoggerPort;
  readonly updater: UpdateService;
}): void {
  const { logger, updater } = deps;

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.UPDATER_GET_STATUS,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: () => updater.getStatus(),
  });

  registerSafeIpcHandler({
    channel: IPC_CHANNELS.UPDATER_APPLY,
    logger,
    inputSchema: EmptyIpcInputSchema,
    handler: async () => {
      try {
        return await updater.applyUpdate();
      } catch (error: unknown) {
        throwAppError(
          'INTERNAL_ERROR',
          error instanceof Error ? error.message : 'Failed to apply update',
          { retryable: false, cause: error },
        );
      }
    },
  });
}
