import type { BrowserWindow } from 'electron';

// Electron can paint an empty surface before the renderer has restored its local theme.
export function showAppWindowWhenReady(window: BrowserWindow): void {
  let painted = false;
  let loaded = false;
  function reveal(): void {
    if (painted && loaded && !window.isDestroyed()) window.show();
  }

  window.once('ready-to-show', () => {
    painted = true;
    reveal();
  });
  window.webContents.once('dom-ready', () => {
    loaded = true;
    reveal();
  });
}
