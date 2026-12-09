import { parseSystemHealthEnvelope } from '@clipopo/shared';
import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS, parseAckEnvelope, type ClipopoDesktopBridge } from '../shared/ipc.js';

const bridge: ClipopoDesktopBridge = {
  getHealth: async () =>
    parseSystemHealthEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_HEALTH)),
  reportClientError: async (report) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.LOG_CLIENT_ERROR, report)),
};

contextBridge.exposeInMainWorld('clipopoBridge', bridge);
