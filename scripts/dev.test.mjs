import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseEnv } from 'node:util';
import { controlPath, listenForStop, requestStop } from './dev/control.ts';
import { developmentSettings, ensureDevelopmentFile, workspace } from './dev/env.ts';
import { projectTmp } from './project-tmp.mjs';

function fixture(t) {
  const root = mkdtempSync(join(projectTmp('tests', 'dev'), 'env-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  copyFileSync(join(workspace, '.env.example'), join(root, '.env.example'));
  writeFileSync(join(root, 'pnpm-workspace.yaml'), '');
  return root;
}

test('generates separate development secrets once, preserving existing configuration', (t) => {
  const root = fixture(t);
  assert.equal(ensureDevelopmentFile(root), true);
  const path = join(root, '.env');
  const values = parseEnv(readFileSync(path, 'utf8'));
  assert.match(values.JWT_SECRET, /^[a-f0-9]{64}$/);
  assert.match(values.CLIP_RUNNER_TOKEN, /^[a-f0-9]{64}$/);
  assert.notEqual(values.JWT_SECRET, values.CLIP_RUNNER_TOKEN);
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o077, 0);
  const defaults = developmentSettings(root, {});
  assert.equal(defaults.heartbeat, join(root, 'tmp', 'cloud-runner', 'runner-heartbeat.json'));
  assert.equal(defaults.serverUrl, 'http://127.0.0.1:8788');
  writeFileSync(path, 'CLIPOPO_SERVER_URL=https://other.example.org');
  assert.equal(ensureDevelopmentFile(root), false);
  assert.equal(readFileSync(path, 'utf8'), 'CLIPOPO_SERVER_URL=https://other.example.org');
});

test('automatic migration is restricted to the local Compose development database', (t) => {
  const root = fixture(t);
  ensureDevelopmentFile(root);
  assert.throws(() => developmentSettings(root, { NODE_ENV: 'production' }), /开发环境/);
  for (const DATABASE_URL of [
    'postgres://127.0.0.1:5432/clipopo',
    'postgres://127.0.0.1:5432/clipopo_test',
    'postgres://other.example.org:5432/clipopo_dev',
    'postgres://127.0.0.1:5433/clipopo_dev',
    'postgres://127.0.0.1:5432/clipopo_dev?host=other.example.org',
  ]) {
    assert.throws(() => developmentSettings(root, { DATABASE_URL }), /DATABASE_URL/);
  }
  mkdirSync(join(root, 'apps/server'), { recursive: true });
  writeFileSync(join(root, 'apps/server/.env'), 'DATABASE_URL=postgres://127.0.0.1/clipopo');
  assert.throws(() => developmentSettings(root, {}), /DATABASE_URL/);
  const settings = developmentSettings(root, {
    CLIPOPO_PG_PORT: '55432',
    DATABASE_URL: 'postgres://127.0.0.1:55432/clipopo_dev',
  });
  assert.equal(settings.pgPort, '55432');
});

test('desktop destination is independent, while local runner URL and token must match', (t) => {
  const root = fixture(t);
  ensureDevelopmentFile(root);
  const overrides = {
    CLIPOPO_SERVER_PORT: '8900',
    CLIPOPO_SERVER_URL: 'https://other.example.org',
  };
  assert.throws(() => developmentSettings(root, overrides), /CLIP_SERVER_URL/);
  assert.throws(
    () => developmentSettings(root, { CLIP_SERVER_URL: 'https://other.example.org' }),
    /CLIP_SERVER_URL/,
  );
  const settings = developmentSettings(root, {
    ...overrides,
    CLIP_SERVER_URL: 'http://127.0.0.1:8900',
  });
  assert.equal(settings.port, 8900);
  mkdirSync(join(root, 'apps/cloud-runner'), { recursive: true });
  writeFileSync(join(root, 'apps/cloud-runner/.env'), 'CLIP_RUNNER_TOKEN=a-different-test-token');
  assert.throws(() => developmentSettings(root, {}), /CLIP_RUNNER_TOKEN/);
});

test('control is project-specific, excludes duplicate launches and acknowledges completed cleanup', async (t) => {
  const path = controlPath(fixture(t));
  assert.notEqual(path, controlPath(fixture(t)));
  assert.equal(await requestStop(path), false);
  const cleanup = Promise.withResolvers();
  const requested = Promise.withResolvers();
  const server = await listenForStop(path, () => {
    requested.resolve();
    return cleanup.promise;
  });
  try {
    await assert.rejects(
      listenForStop(path, async () => true),
      /已.*运行/,
    );
    const result = requestStop(path);
    await requested.promise;
    cleanup.resolve(true);
    assert.equal(await result, true);
  } finally {
    server.close();
    await once(server, 'close');
  }
  assert.equal(await requestStop(path), false);
});

test('a failed shutdown is reported to the requesting terminal', async (t) => {
  const path = controlPath(fixture(t));
  const server = await listenForStop(path, async () => false);
  try {
    await assert.rejects(requestStop(path), /停止未完成/);
  } finally {
    server.close();
    await once(server, 'close');
  }
});
