import { ipcRenderer } from 'electron';
import {
  ApplyUpdateResultSchema,
  AppUpdateStatusDtoSchema,
  IPC_CHANNELS,
  parseTypedEnvelope,
  type ClipopoDesktopBridge,
} from '../shared/ipc.js';

export const updaterBridgeMethods: Pick<
  ClipopoDesktopBridge,
  'getAppUpdateStatus' | 'applyAppUpdate' | 'onAppUpdateStatus'
> = {
  getAppUpdateStatus: async () =>
    parseTypedEnvelope(
      AppUpdateStatusDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.UPDATER_GET_STATUS),
    ),
  applyAppUpdate: async () =>
    parseTypedEnvelope(
      ApplyUpdateResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.UPDATER_APPLY),
    ),
  onAppUpdateStatus: (listener) => {
    const handler = (_event: unknown, payload: unknown): void => {
      const parsed = AppUpdateStatusDtoSchema.safeParse(payload);
      if (parsed.success) {
        listener(parsed.data);
      }
    };
    ipcRenderer.on(IPC_CHANNELS.UPDATER_STATUS_PUSH, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.UPDATER_STATUS_PUSH, handler);
    };
  },
};
