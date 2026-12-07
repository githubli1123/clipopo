import { buildSystemHealth, type ClockPort } from '@clipopo/core';
import { IPC_CHANNELS } from '@clipopo/shared';
import { ipcMain } from 'electron';

const systemClock: ClockPort = {
  nowIso: () => new Date().toISOString(),
  nowMs: () => Date.now(),
};

export function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.SYSTEM_HEALTH, () => buildSystemHealth('desktop', systemClock));
}
