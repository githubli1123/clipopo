import type { LoggerPort } from '@clipopo/core';
import { throwAppError } from '@clipopo/shared';
import {
  EmptyIpcInputSchema,
  IPC_CHANNELS,
  RunnerUpdateSchema,
  VerifyTaskSchema,
  type Ack,
  type RunnerSettings,
} from '../shared/ipc.js';
import type { DesktopRunner } from './clip/desktop-runner.js';
import type { LocalStore } from './db/local-store.js';
import { registerSafeIpcHandler } from './ipc-wrapper.js';
import type { RunnerClient } from './sync/runner-client.js';

export function registerRunnerHandlers(
  logger: LoggerPort,
  localStore: LocalStore,
  client: RunnerClient,
  runner: DesktopRunner,
) {
  const scope = () => ({
    session: localStore.requireAuthSession(),
    signal: localStore.workspaceSignal,
  });
  registerSafeIpcHandler({
    logger,
    channel: IPC_CHANNELS.RUNNER_SETTINGS,
    inputSchema: EmptyIpcInputSchema,
    handler: async (): Promise<RunnerSettings> => {
      const account = scope();
      const { devices } = await client.devices(account);
      account.signal.throwIfAborted();
      return {
        devices,
        currentDeviceId: account.session.device.id,
        preventSleep: localStore.getKv('runner_prevent_sleep') === 'true',
      };
    },
  });
  registerSafeIpcHandler({
    logger,
    channel: IPC_CHANNELS.RUNNER_UPDATE,
    inputSchema: RunnerUpdateSchema,
    handler: async ({ input }): Promise<Ack> => {
      const account = scope();
      if (account.session.device.id !== input.currentDeviceId)
        throwAppError('CONFLICT', '当前账号已更改，请重新打开设置。');
      const { change } = input;
      if (change.kind === 'sleep') localStore.setKv('runner_prevent_sleep', String(change.enabled));
      else await client.changeDevice(account, change);
      account.signal.throwIfAborted();
      return { accepted: true };
    },
  });
  registerSafeIpcHandler({
    logger,
    channel: IPC_CHANNELS.CLIP_VERIFY,
    inputSchema: VerifyTaskSchema,
    handler: async ({ input }): Promise<Ack> => {
      if (input.action === 'confirm_duration') await client.confirmDuration(scope(), input.taskId);
      else if (input.action === 'takeover') await runner.takeover(input.taskId);
      else await runner.resume(input.taskId);
      return { accepted: true };
    },
  });
}
