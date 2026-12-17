import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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

  it('allows clipopo-blob and https media/img sources in renderer CSP while restricting scripts', () => {
    const html = readFileSync(resolve(import.meta.dirname, '../renderer/index.html'), 'utf8');
    const cspMatch = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(html);
    expect(cspMatch?.[1]).toBeTruthy();
    const csp = cspMatch?.[1] ?? '';

    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toMatch(/font-src[^;]*'self'/);
    expect(csp).toMatch(/font-src[^;]*data:/);
    expect(csp).toMatch(/img-src[^;]*clipopo-blob:/);
    expect(csp).toMatch(/media-src[^;]*clipopo-blob:/);
    expect(csp).toMatch(/media-src[^;]*https:/);
  });
});
