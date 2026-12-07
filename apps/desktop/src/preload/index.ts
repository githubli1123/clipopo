import { IPC_CHANNELS, type SystemHealth } from '@clipopo/shared';
import { contextBridge, ipcRenderer } from 'electron';

export interface ClipopoDesktopBridge {
  getHealth(): Promise<SystemHealth>;
}

const bridge: ClipopoDesktopBridge = {
  getHealth: () => ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_HEALTH) as Promise<SystemHealth>,
};

contextBridge.exposeInMainWorld('clipopoBridge', bridge);
