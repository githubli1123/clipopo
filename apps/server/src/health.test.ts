import { describe, expect, it } from 'vitest';
import { loadServerEnv } from './env.js';
import { getServerHealth } from './health.js';

describe('@clipopo/server', () => {
  it('returns server health status via core builder', () => {
    const health = getServerHealth({
      nowIso: () => '2026-12-07T00:00:00.000Z',
      nowMs: () => 1796601600000,
    });

    expect(health.status).toBe('ok');
    expect(health.platform).toBe('server');
  });

  it('parses server env defaults and overrides with Zod', () => {
    expect(loadServerEnv({})).toEqual({ port: 8787, nodeEnv: 'development' });
    expect(loadServerEnv({ CLIPOPO_SERVER_PORT: '', NODE_ENV: '' })).toEqual({
      port: 8787,
      nodeEnv: 'development',
    });
    expect(loadServerEnv({ CLIPOPO_SERVER_PORT: '9000', NODE_ENV: 'production' })).toEqual({
      port: 9000,
      nodeEnv: 'production',
    });
  });
});
