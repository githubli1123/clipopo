import { randomUUID } from 'node:crypto';
import type { LoggerPort } from '@clipopo/core';
import {
  createAppError,
  isAppError,
  toPublicAppError,
  type IpcChannel,
  type IpcResult,
} from '@clipopo/shared';
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import type { z } from 'zod';

export interface SafeIpcHandlerOptions<TInput, TOutput> {
  readonly channel: IpcChannel;
  readonly logger: LoggerPort;
  readonly inputSchema?: z.ZodType<TInput>;
  readonly handler: (context: {
    readonly traceId: string;
    readonly event: IpcMainInvokeEvent;
    readonly input: TInput;
    readonly logger: LoggerPort;
  }) => Promise<TOutput> | TOutput;
}

export function registerSafeIpcHandler<TInput, TOutput>(
  options: SafeIpcHandlerOptions<TInput, TOutput>,
): void {
  const { channel, logger, inputSchema, handler } = options;

  ipcMain.handle(channel, async (event, rawInput: unknown): Promise<IpcResult<TOutput>> => {
    const traceId = randomUUID();
    const startedAt = Date.now();
    const reqLogger = logger.child({ traceId, channel });

    try {
      let parsedInput: TInput;
      if (inputSchema) {
        const parsed = inputSchema.safeParse(rawInput);
        if (!parsed.success) {
          const invalid = createAppError('INVALID_INPUT', 'Invalid IPC payload', {
            retryable: false,
            cause: parsed.error.issues,
          });
          reqLogger.warn('ipc validation failed', {
            durationMs: Date.now() - startedAt,
            issues: parsed.error.issues,
          });
          return { ok: false, traceId, error: toPublicAppError(invalid) };
        }
        parsedInput = parsed.data;
      } else {
        parsedInput = undefined as TInput;
      }

      const value = await handler({ traceId, event, input: parsedInput, logger: reqLogger });
      reqLogger.info('ipc completed', { durationMs: Date.now() - startedAt });
      return { ok: true, traceId, value };
    } catch (error: unknown) {
      const durationMs = Date.now() - startedAt;
      if (isAppError(error)) {
        reqLogger.warn('ipc failed with domain error', {
          durationMs,
          code: error.code,
          errorMessage: error.message,
          cause: error.cause,
        });
        return { ok: false, traceId, error: toPublicAppError(error) };
      }

      reqLogger.error('ipc failed with unexpected error', { durationMs, error });
      return { ok: false, traceId, error: toPublicAppError(error) };
    }
  });
}
