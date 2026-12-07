import { describe, expect, it } from 'vitest';
import { createSecureWebPreferences } from './security.js';

describe('Electron security baseline', () => {
  it('enforces strict isolation, disabled nodeIntegration, and sandbox', () => {
    const prefs = createSecureWebPreferences('/path/to/preload.js');
    expect(prefs.contextIsolation).toBe(true);
    expect(prefs.nodeIntegration).toBe(false);
    expect(prefs.sandbox).toBe(true);
    expect(prefs.webSecurity).toBe(true);
    expect(prefs.allowRunningInsecureContent).toBe(false);
  });
});
