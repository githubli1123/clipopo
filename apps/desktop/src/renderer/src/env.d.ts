/// <reference types="vite/client" />

import type { SystemHealth } from '@clipopo/shared';

export interface ClipopoDesktopBridge {
  getHealth(): Promise<SystemHealth>;
}

declare global {
  interface Window {
    readonly clipopoBridge?: ClipopoDesktopBridge;
  }
}

export {};
