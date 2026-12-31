import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { loadDesktopEnv, resolveDesktopProfile } from './env.js';

it('keeps installed, development and named instances in separate profiles', () => {
  expect(resolveDesktopProfile(true)).toEqual({ profile: 'Clipopo Workspace', instanceName: null });
  expect(resolveDesktopProfile(true, 'dev')).toEqual(resolveDesktopProfile(true));
  expect(resolveDesktopProfile(false)).toEqual({
    profile: 'Clipopo Workspace-dev',
    instanceName: 'dev',
  });
  for (const instance of ['reader-a', 'reader-b']) {
    const config = loadDesktopEnv({ CLIPOPO_DEBUG_INSTANCE: instance });
    expect(resolveDesktopProfile(false, config.debugInstance)).toEqual({
      profile: 'Clipopo Workspace-' + instance,
      instanceName: instance,
    });
  }
  expect(() => loadDesktopEnv({ CLIPOPO_DEBUG_INSTANCE: '../outside' })).toThrow();
});

it('configures a login default independently of the development profile', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-env-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  expect(loadDesktopEnv({}, root).serverUrl).toBe('http://127.0.0.1:8788');
  writeFileSync(
    join(root, '.env'),
    [
      'CLIPOPO_SERVER_URL=http://192.168.1.20:8788',
      'CLIP_SERVER_URL=http://runner.example.org',
      'CLIPOPO_DEBUG_INSTANCE=unwanted',
      'ELECTRON_RENDERER_URL=https://unwanted.example.org',
      'CLIPOPO_DEBUG_DUMP_CLIP=FALSE',
      'JWT_SECRET=server-only',
    ].join('\n'),
  );

  const lan = loadDesktopEnv({}, root);
  expect(lan.serverUrl).toBe('http://192.168.1.20:8788');
  expect(lan.debugInstance).toBeUndefined();
  expect(lan.rendererDevUrl).toBeUndefined();
  expect(lan.debugDumpClip).toBe(false);
  expect(JSON.stringify(lan)).not.toContain('server-only');
  const remote = loadDesktopEnv({ CLIPOPO_SERVER_URL: 'https://dev.example.org' }, root);
  expect(remote.serverUrl).toBe('https://dev.example.org');
  expect(resolveDesktopProfile(false, lan.debugInstance)).toEqual(
    resolveDesktopProfile(false, remote.debugInstance),
  );
  expect(loadDesktopEnv({}).serverUrl).toBe('http://127.0.0.1:8788');
  expect(() => loadDesktopEnv({ CLIPOPO_SERVER_URL: 'file:///tmp' }, root)).toThrow();
});
