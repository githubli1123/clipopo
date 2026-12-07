import { describe, expect, it } from 'vitest';
import { createSecureWebPreferences } from './security.js';

describe('Electron security baseline', () => {
  it('enforces strict isolation, disabled nodeIntegration, and sandbox', () => {
    const prefs = createSecureWebPreferences('/path/to/preload.cjs');
    expect(prefs.contextIsolation).toBe(true);
    expect(prefs.nodeIntegration).toBe(false);
    expect(prefs.sandbox).toBe(true);
    expect(prefs.webSecurity).toBe(true);
    expect(prefs.allowRunningInsecureContent).toBe(false);
  });

  it('rejects .mjs preload scripts under sandbox mode', () => {
    expect(() => createSecureWebPreferences('/path/to/preload.mjs')).toThrow(/\.mjs/);
  });
});
