import type { LoggerPort } from '@clipopo/core';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AuthSessionResponseSchema,
  ClipJobDtoSchema,
  type AuthSessionResponse,
} from '@clipopo/shared';
import { afterAll, beforeAll, beforeEach, vi } from 'vitest';
import { DashScope } from '../ai/dashscope.js';
import { JobAiGateway } from '../ai/gateway.js';
import { createSiteSpecRegistry } from '../clip/site-spec-registry.js';
import { createPgDb, type PgDbConnection } from '../db/client.js';
import { loadDotEnvFiles, loadServerEnv, loadTestDatabaseUrl, type AiConfig } from '../env.js';
import { createServerApp, type ServerApp } from '../http.js';
import { createPgRepositories } from '../repositories/pg-repositories.js';
import { LocalCloudBlobStorage } from '../storage/local-blob-storage.js';
import { value } from './ai-requests.js';
import { resetTestDatabase } from './test-db.js';
let conn: PgDbConnection;
let registry: Awaited<ReturnType<typeof createSiteSpecRegistry>>;
let app: ServerApp;
let gateway: JobAiGateway;
let dir: string;
let session: AuthSessionResponse;
let config: AiConfig;
let time: number;
const clock = () => new Date(time);
const logger: LoggerPort = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  debug: vi.fn(),
  child() {
    return this;
  },
};
const network = vi.fn<typeof fetch>();
const runner = randomUUID();
function call(path: string, body?: object, token = session.accessToken) {
  return app.request('/v1/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
async function register() {
  const input = {
    email: randomUUID() + '@example.org',
    password: randomUUID(),
    deviceName: 'phone',
    platform: 'mobile',
  };
  const signup = await call('auth/register', input, '');
  return AuthSessionResponseSchema.parse(await value(signup));
}
async function job(id: string) {
  return ClipJobDtoSchema.parse((await value(await call('clip-jobs/' + id))).job);
}
beforeAll(async () => {
  loadDotEnvFiles();
  conn = createPgDb(loadTestDatabaseUrl());
  registry = await createSiteSpecRegistry(logger);
  dir = await mkdtemp(join(tmpdir(), 'clipopo-ai-'));
});
beforeEach(async () => {
  await resetTestDatabase(conn.db);
  time = Date.now();
  network.mockReset();
  const jwtSecret = randomUUID();
  config = loadServerEnv({
    JWT_SECRET: jwtSecret,
    DATABASE_URL: loadTestDatabaseUrl(),
    DASHSCOPE_API_KEY: randomUUID(),
    AI_FLASH_MODEL: 'fast',
    AI_PRO_MODEL: 'vision',
  }).ai;
  const storage = new LocalCloudBlobStorage(dir);
  gateway = new JobAiGateway(conn.db, config, new DashScope(config, storage, network), clock);
  app = createServerApp(logger, {
    jwtSecret,
    runnerToken: runner,
    blobStorage: storage,
    ai: gateway,
    repos: createPgRepositories(conn.db),
    siteSpecRegistry: registry,
    clock,
  });
  session = await register();
});
afterAll(async () => {
  registry.close();
  await conn.close();
  await rm(dir, { recursive: true, force: true });
});

export { conn, app, gateway, session, config, clock, network, runner, call, register, job, logger };
export const advanceTime = (ms: number) => {
  time += ms;
};
