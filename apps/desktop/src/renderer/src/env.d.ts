/// <reference types="vite/client" />

import type { Ack, ClientErrorReport, IpcResult, SystemHealth } from '@clipopo/shared';

export interface ClipopoDesktopBridge {
  getHealth(): Promise<IpcResult<SystemHealth>>;
  reportClientError(report: ClientErrorReport): Promise<IpcResult<Ack>>;
}

declare global {
  interface Window {
    readonly clipopoBridge?: ClipopoDesktopBridge;
  }
}

export {};
