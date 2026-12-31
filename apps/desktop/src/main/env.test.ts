import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { loadDesktopEnv, readProductionUrls, resolveDesktopProfile } from './env.js';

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
  expect(loadDesktopEnv({}, { devRoot: root }).serverUrl).toBe('http://127.0.0.1:8788');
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

  const lan = loadDesktopEnv({}, { devRoot: root });
  expect(lan.serverUrl).toBe('http://192.168.1.20:8788');
  expect(lan.debugInstance).toBeUndefined();
  expect(lan.rendererDevUrl).toBeUndefined();
  expect(lan.debugDumpClip).toBe(false);
  expect(JSON.stringify(lan)).not.toContain('server-only');
  const remote = loadDesktopEnv(
    { CLIPOPO_SERVER_URL: 'https://dev.example.org' },
    { devRoot: root },
  );
  expect(remote.serverUrl).toBe('https://dev.example.org');
  expect(resolveDesktopProfile(false, lan.debugInstance)).toEqual(
    resolveDesktopProfile(false, remote.debugInstance),
  );
  expect(loadDesktopEnv({}).serverUrl).toBe('http://127.0.0.1:8788');
  expect(() => loadDesktopEnv({ CLIPOPO_SERVER_URL: 'file:///tmp' }, { devRoot: root })).toThrow();
});

it('packages only production origins and ignores developer defaults at launch', ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-prod-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, '.env'), 'CLIPOPO_SERVER_URL=http://127.0.0.1:8788');
  expect(readProductionUrls(root)).toEqual({
    CLIPOPO_SERVER_URL: 'https://clipopo.gulpwarm.cn',
    CLIPOPO_UPDATE_SERVER_URL: 'https://clipopo.gulpwarm.cn',
  });
  const prod = join(root, '.env.prod');
  writeFileSync(
    prod,
    [
      'CLIPOPO_SERVER_URL=https://account.example.org',
      'CLIPOPO_UPDATE_SERVER_URL=https://updates.example.org',
      'JWT_SECRET=private',
      'COS_SECRET_KEY=private',
    ].join('\n'),
  );
  const clipopo = readProductionUrls(root);
  expect(clipopo).toEqual({
    CLIPOPO_SERVER_URL: 'https://account.example.org',
    CLIPOPO_UPDATE_SERVER_URL: 'https://updates.example.org',
  });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ clipopo }));
  const installed = loadDesktopEnv(
    { CLIPOPO_SERVER_URL: 'http://127.0.0.1:8788' },
    { packagedRoot: root },
  );
  expect(installed.serverUrl).toBe('https://account.example.org');
  expect(installed.updateServerUrl).toBe('https://updates.example.org');
  for (const url of [
    'http://127.0.0.1:8788',
    'https://user:password@example.org',
    'https://example.org/v1',
    'https://example.org?token=test',
  ]) {
    writeFileSync(prod, 'CLIPOPO_SERVER_URL=' + url);
    expect(() => readProductionUrls(root)).toThrow();
  }
});
