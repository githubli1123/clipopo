import { IPC_CHANNELS, parseSystemHealth, type SystemHealth } from '@clipopo/shared';
import { contextBridge, ipcRenderer } from 'electron';

export interface ClipopoDesktopBridge {
  getHealth(): Promise<SystemHealth>;
}

const bridge: ClipopoDesktopBridge = {
  getHealth: async () => parseSystemHealth(await ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_HEALTH)),
};

contextBridge.exposeInMainWorld('clipopoBridge', bridge);
