/// <reference types="vite/client" />

import type { ClipopoDesktopBridge } from '../../shared/ipc.js';

declare global {
  interface Window {
    readonly clipopoBridge?: ClipopoDesktopBridge;
  }
}

export {};
