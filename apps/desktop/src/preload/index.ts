import {
  IPC_CHANNELS,
  parseAckResult,
  parseSystemHealthResult,
  type Ack,
  type ClientErrorReport,
  type IpcResult,
  type SystemHealth,
} from '@clipopo/shared';
import { contextBridge, ipcRenderer } from 'electron';

export interface ClipopoDesktopBridge {
  getHealth(): Promise<IpcResult<SystemHealth>>;
  reportClientError(report: ClientErrorReport): Promise<IpcResult<Ack>>;
}

const bridge: ClipopoDesktopBridge = {
  getHealth: async () =>
    parseSystemHealthResult(await ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_HEALTH)),
  reportClientError: async (report) =>
    parseAckResult(await ipcRenderer.invoke(IPC_CHANNELS.LOG_CLIENT_ERROR, report)),
};

contextBridge.exposeInMainWorld('clipopoBridge', bridge);
