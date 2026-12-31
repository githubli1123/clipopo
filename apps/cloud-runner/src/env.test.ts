import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { loadCloudRunnerEnv, readRunnerSettings } from './env.js';

it('reads only runner settings in development and ignores project files in production', ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'runner-env-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'apps', 'cloud-runner');
  const src = join(app, 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(root, 'pnpm-workspace.yaml'), '');
  writeFileSync(
    join(root, '.env'),
    [
      'CLIPOPO_SERVER_URL=https://desktop.example.org',
      'CLIP_SERVER_URL=http://127.0.0.1:8788',
      'CLIP_RUNNER_TOKEN=development-token',
      'CLOUD_RUNNER_CONCURRENCY=2',
      'JWT_SECRET=server-only',
      'DATABASE_URL=server-only',
    ].join('\n'),
  );
  writeFileSync(join(app, '.env'), 'CLOUD_RUNNER_CONCURRENCY=3\nDASHSCOPE_API_KEY=server-only');
  const settings = readRunnerSettings({}, src);
  expect(settings).not.toHaveProperty('JWT_SECRET');
  expect(settings).not.toHaveProperty('DATABASE_URL');
  expect(settings).not.toHaveProperty('DASHSCOPE_API_KEY');
  const scratchDir = join(root, 'tmp', 'cloud-runner');
  expect(loadCloudRunnerEnv(settings)).toMatchObject({
    serverUrl: 'http://127.0.0.1:8788',
    concurrency: 3,
    scratchDir,
    heartbeatFile: join(scratchDir, 'runner-heartbeat.json'),
  });
  const custom = readRunnerSettings(
    { CLOUD_RUNNER_CONCURRENCY: '4', CLOUD_RUNNER_SCRATCH_DIR: root },
    src,
  );
  expect(loadCloudRunnerEnv(custom)).toMatchObject({ concurrency: 4, scratchDir: root });
  const prod = readRunnerSettings({ NODE_ENV: 'production' }, src);
  expect(prod['CLIP_SERVER_URL']).toBeUndefined();
  expect(prod['CLIP_RUNNER_TOKEN']).toBeUndefined();
  expect(prod['CLOUD_RUNNER_SCRATCH_DIR']).toBeUndefined();
  expect(() => loadCloudRunnerEnv(prod)).toThrow();
});
