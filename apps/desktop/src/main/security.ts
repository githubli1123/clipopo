import type { BrowserWindowConstructorOptions } from 'electron';

export function createSecureWebPreferences(
  preloadPath: string,
): NonNullable<BrowserWindowConstructorOptions['webPreferences']> {
  if (preloadPath.endsWith('.mjs')) {
    throw new Error('Sandboxed Electron preload requires CommonJS (.cjs or .js), not .mjs');
  }

  return {
    preload: preloadPath,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
  };
}
