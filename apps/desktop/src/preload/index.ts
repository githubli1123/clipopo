import {
  IPC_CHANNELS,
  parseAckResult,
  parseSystemHealthResult,
  type ClipopoDesktopBridge,
} from '@clipopo/shared';
import { contextBridge, ipcRenderer } from 'electron';

const bridge: ClipopoDesktopBridge = {
  getHealth: async () =>
    parseSystemHealthResult(await ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_HEALTH)),
  reportClientError: async (report) =>
    parseAckResult(await ipcRenderer.invoke(IPC_CHANNELS.LOG_CLIENT_ERROR, report)),
};

contextBridge.exposeInMainWorld('clipopoBridge', bridge);
