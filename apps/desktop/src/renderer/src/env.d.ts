/// <reference types="vite/client" />

import type { ClipopoDesktopBridge } from '@clipopo/shared';

declare global {
  interface Window {
    readonly clipopoBridge?: ClipopoDesktopBridge;
  }
}

export {};
