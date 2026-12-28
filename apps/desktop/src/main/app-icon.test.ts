import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveAppIconPath } from './app-icon.js';

const desktopRoot = resolve(import.meta.dirname, '..', '..');

describe('resolveAppIconPath', () => {
  it('resolves the dev runtime icon under apps/desktop/resources/icons', () => {
    const resolved = resolveAppIconPath({
      isPackaged: false,
      resourcesPath: '/unused',
      appPath: desktopRoot,
    });
    expect(resolved).toBe(join(desktopRoot, 'resources', 'icons', 'clipopo.png'));
  });

  it('resolves the packaged runtime icon under resourcesPath/icons', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'clipopo-icon-test-'));
    try {
      const iconsDir = join(tempDir, 'icons');
      mkdirSync(iconsDir, { recursive: true });
      const expected = join(iconsDir, 'clipopo.png');
      writeFileSync(expected, 'png');
      const resolved = resolveAppIconPath({
        isPackaged: true,
        resourcesPath: tempDir,
        appPath: '/unused',
      });
      expect(resolved).toBe(expected);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('returns undefined when the icon file does not exist', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'clipopo-icon-missing-'));
    try {
      expect(
        resolveAppIconPath({
          isPackaged: true,
          resourcesPath: tempDir,
          appPath: tempDir,
        }),
      ).toBeUndefined();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('includes required packaging icon assets in resources/icons', () => {
    for (const file of ['clipopo.icns', 'clipopo.ico', 'clipopo.png']) {
      expect(existsSync(join(desktopRoot, 'resources', 'icons', file))).toBe(true);
    }
  });
});
