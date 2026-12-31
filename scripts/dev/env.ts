import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { loadCloudRunnerEnv, readRunnerSettings } from '../../apps/cloud-runner/src/env.ts';
import { loadServerEnv } from '../../apps/server/src/env.ts';

export const workspace = resolve(import.meta.dirname, '../..');

export function ensureDevelopmentFile(root: string): boolean {
  const file = join(root, '.env');
  if (existsSync(file)) return false;
  const template = readFileSync(join(root, '.env.example'), 'utf8');
  const text = template.replace(
    /^(JWT_SECRET|CLIP_RUNNER_TOKEN)=.*$/gm,
    (_, key: string) => key + '=' + randomBytes(32).toString('hex'),
  );
  writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
  return true;
}

export function developmentSettings(root = workspace, system = process.env) {
  const defaults = parseEnv(readFileSync(join(root, '.env'), 'utf8'));
  const privateFile = join(root, 'apps/server/.env');
  const values = {
    ...defaults,
    ...(existsSync(privateFile) ? parseEnv(readFileSync(privateFile, 'utf8')) : {}),
    ...system,
  };
  const server = loadServerEnv(values);
  if (server.nodeEnv !== 'development') throw new Error('pnpm dev 仅用于开发环境。');
  const database = URL.parse(server.databaseUrl);
  const pgPort = system['CLIPOPO_PG_PORT'] || defaults['CLIPOPO_PG_PORT'] || '5432';
  if (
    !database ||
    !['postgres:', 'postgresql:'].includes(database.protocol) ||
    database.hostname !== '127.0.0.1' ||
    (database.port || '5432') !== pgPort ||
    database.pathname !== '/clipopo_dev' ||
    database.search ||
    database.hash
  ) {
    throw new Error(
      '一键启动仅初始化本机 Docker 的 clipopo_dev 库。请核对 DATABASE_URL 和 CLIPOPO_PG_PORT。',
    );
  }
  const runnerDir = join(root, 'apps/cloud-runner');
  const runner = loadCloudRunnerEnv(readRunnerSettings(system, join(runnerDir, 'src')));
  const runnerUrl = new URL(runner.serverUrl);
  if (
    !['127.0.0.1', 'localhost'].includes(runnerUrl.hostname) ||
    runnerUrl.origin !== runner.serverUrl ||
    runnerUrl.protocol !== 'http:' ||
    Number(runnerUrl.port || 80) !== server.port
  ) {
    throw new Error(
      'CLIP_SERVER_URL 应指向本次启动的开发后端。只连已有服务器请用 pnpm dev:desktop。',
    );
  }
  if (!server.runnerToken || server.runnerToken !== runner.runnerToken) {
    throw new Error('后端和抓取服务的 CLIP_RUNNER_TOKEN 必须一致。');
  }
  return {
    pgPort,
    host: server.host,
    port: server.port,
    serverUrl: runner.serverUrl,
    heartbeat: resolve(runnerDir, runner.heartbeatFile),
  };
}
