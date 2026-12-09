import type { LoggerPort } from '@clipopo/core';
import { createAppError, type ResultEnvelope } from '@clipopo/shared';
import type { IpcMainInvokeEvent } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClientErrorReportSchema, EmptyIpcInputSchema, IPC_CHANNELS } from '../shared/ipc.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';

type IpcListener = (event: IpcMainInvokeEvent, rawInput: unknown) => Promise<unknown>;

const handlers = new Map<string, IpcListener>();

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, listener: IpcListener) => {
      handlers.set(channel, listener);
    }),
  },
}));

function createMockLogger(): { logger: LoggerPort; warn: ReturnType<typeof vi.fn> } {
  const warn = vi.fn();
  const logger: LoggerPort = {
    debug: vi.fn(),
    info: vi.fn(),
    warn,
    error: vi.fn(),
    fatal: vi.fn(),
    child: () => logger,
  };
  return { logger, warn };
}

const FAKE_EVENT = {} as IpcMainInvokeEvent;

function getRegisteredListener(channel: string): IpcListener {
  const listener = handlers.get(channel);
  if (!listener) {
    throw new Error(`Expected listener registered for ${channel}`);
  }
  return listener;
}

describe('registerSafeIpcHandler', () => {
  beforeEach(() => {
    handlers.clear();
  });

  it('accepts undefined for EmptyIpcInputSchema and returns ok envelope', async () => {
    const { logger } = createMockLogger();
    const handlerSpy = vi.fn(({ input }: { readonly input: undefined }) => ({
      received: input,
      ok: true,
    }));

    registerSafeIpcHandler({
      channel: IPC_CHANNELS.SYSTEM_HEALTH,
      logger,
      inputSchema: EmptyIpcInputSchema,
      handler: handlerSpy,
    });

    const listener = getRegisteredListener(IPC_CHANNELS.SYSTEM_HEALTH);
    const result = (await listener(FAKE_EVENT, undefined)) as ResultEnvelope<{
      received: undefined;
      ok: boolean;
    }>;

    expect(handlerSpy).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.traceId.length).toBeGreaterThan(0);
      expect(result.value).toEqual({ received: undefined, ok: true });
    }
  });

  it('rejects non-undefined payload on EmptyIpcInputSchema with INVALID_INPUT', async () => {
    const { logger, warn } = createMockLogger();
    const handlerSpy = vi.fn(() => ({ ok: true }));

    registerSafeIpcHandler({
      channel: IPC_CHANNELS.SYSTEM_HEALTH,
      logger,
      inputSchema: EmptyIpcInputSchema,
      handler: handlerSpy,
    });

    const listener = getRegisteredListener(IPC_CHANNELS.SYSTEM_HEALTH);
    const result = (await listener(FAKE_EVENT, { unexpected: true })) as ResultEnvelope<unknown>;

    expect(handlerSpy).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('INVALID_INPUT');
      expect(result.error.retryable).toBe(false);
    }
  });

  it('validates object inputSchema and passes parsed payload to handler', async () => {
    const { logger } = createMockLogger();
    const receivedMessages: string[] = [];

    registerSafeIpcHandler({
      channel: IPC_CHANNELS.LOG_CLIENT_ERROR,
      logger,
      inputSchema: ClientErrorReportSchema,
      handler: ({ input }) => {
        receivedMessages.push(input.message);
        return { accepted: true as const };
      },
    });

    const listener = getRegisteredListener(IPC_CHANNELS.LOG_CLIENT_ERROR);
    const result = (await listener(FAKE_EVENT, {
      source: 'window-error',
      message: 'boom',
    })) as ResultEnvelope<{ accepted: true }>;

    expect(receivedMessages).toEqual(['boom']);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual({ accepted: true });
    }
  });

  it('sanitizes thrown AppError with toPublicAppError while logging cause', async () => {
    const { logger, warn } = createMockLogger();

    registerSafeIpcHandler({
      channel: IPC_CHANNELS.SYSTEM_HEALTH,
      logger,
      inputSchema: EmptyIpcInputSchema,
      handler: () => {
        throw Object.assign(
          new Error('missing resource'),
          createAppError('NOT_FOUND', 'missing resource', {
            retryable: false,
            cause: new Error('internal sql secret'),
          }),
        );
      },
    });

    const listener = getRegisteredListener(IPC_CHANNELS.SYSTEM_HEALTH);
    const result = (await listener(FAKE_EVENT, undefined)) as ResultEnvelope<unknown>;

    expect(warn).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual({
        code: 'NOT_FOUND',
        message: 'missing resource',
        retryable: false,
      });
      expect('cause' in result.error).toBe(false);
    }
  });
});
