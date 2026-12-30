import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { LoggerPort } from '@clipopo/core';
import type { LatestReleaseResponse } from '@clipopo/shared';
import { createServerApp, type ServerAppVariables } from '../http.js';
import type { ReleaseStore } from '../releases/cos-release-store.js';
import { createReleaseRoutes } from './releases.js';

function createNoopLogger(): LoggerPort {
  const noop = (): void => {};
  return {
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
    child: () => createNoopLogger(),
  };
}

function createTestApp(releaseStore?: ReleaseStore, maxRequests = 60) {
  const app = new Hono<{ Variables: ServerAppVariables }>();
  app.use('*', async (c, next) => {
    c.set('traceId', 'trace-test-1');
    await next();
  });
  app.onError((error, c) => {
    const appErr = error as { code?: string; message?: string };
    const status =
      appErr.code === 'INVALID_INPUT'
        ? 400
        : appErr.code === 'NOT_FOUND'
          ? 404
          : appErr.code === 'RATE_LIMITED'
            ? 429
            : 500;
    return c.json({ ok: false, traceId: 'trace-test-1', error: appErr }, status);
  });
  app.route(
    '/v1/releases',
    createReleaseRoutes({
      releaseStore,
      rateLimit: { windowMs: 60_000, maxRequests },
    }),
  );
  return app;
}

const SAMPLE_RELEASE: LatestReleaseResponse = {
  manifestRaw: '{"version":"0.1.1","releasedAt":"2026-12-27T12:00:00Z","notes":"","assets":{}}',
  signature: 'S'.repeat(88),
  downloadUrls: {
    'darwin-arm64': 'https://webclip-1381111088.cos.ap-shanghai.myqcloud.com/releases/0.1.1/a.zip',
  },
  expiresAt: '2026-12-27T12:15:00.000Z',
};

describe('GET /v1/releases/latest', () => {
  it('returns 404 when release store is not configured', async () => {
    const app = createTestApp(undefined);
    const res = await app.request('/v1/releases/latest');
    expect(res.status).toBe(404);
  });

  it('returns 400 for invalid target query parameter', async () => {
    const store: ReleaseStore = { getLatestRelease: vi.fn().mockResolvedValue(SAMPLE_RELEASE) };
    const app = createTestApp(store);
    const res = await app.request('/v1/releases/latest?target=linux-arm64');
    expect(res.status).toBe(400);
  });

  it('returns signed manifest response with no-store cache header', async () => {
    const getLatestRelease = vi.fn().mockResolvedValue(SAMPLE_RELEASE);
    const app = createTestApp({ getLatestRelease });
    const res = await app.request('/v1/releases/latest?target=darwin-arm64');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(getLatestRelease).toHaveBeenCalledWith('darwin-arm64');
    const json = (await res.json()) as { ok: boolean; value: LatestReleaseResponse };
    expect(json.ok).toBe(true);
    expect(json.value).toEqual(SAMPLE_RELEASE);
  });

  it('enforces rate limiting', async () => {
    const store: ReleaseStore = { getLatestRelease: vi.fn().mockResolvedValue(SAMPLE_RELEASE) };
    const app = createTestApp(store, 2);
    expect((await app.request('/v1/releases/latest')).status).toBe(200);
    expect((await app.request('/v1/releases/latest')).status).toBe(200);
    expect((await app.request('/v1/releases/latest')).status).toBe(429);
  });

  it('serves /v1/releases/latest without auth while keeping /v1/clean and /v1/clip/site-specs protected', async () => {
    const getLatestRelease = vi.fn().mockResolvedValue(SAMPLE_RELEASE);
    const app = createServerApp(createNoopLogger(), {
      jwtSecret: 'release-route-secret-at-least-16',
      repos: {
        auth: {} as never,
        documents: {} as never,
        blobs: {} as never,
        clipJobs: {} as never,
        mobilePush: {} as never,
        diagnostics: {} as never,
      },
      blobStorage: {} as never,
      siteSpecRegistry: { getSpecs: () => [], getVersion: () => 'v1', close: () => {} } as never,
      releaseStore: { getLatestRelease },
    });

    const releaseRes = await app.request('/v1/releases/latest?target=darwin-arm64');
    expect(releaseRes.status).toBe(200);
    expect(getLatestRelease).toHaveBeenCalledWith('darwin-arm64');
    const releaseJson = (await releaseRes.json()) as {
      ok: boolean;
      value: LatestReleaseResponse;
    };
    expect(releaseJson.ok).toBe(true);
    expect(releaseJson.value).toEqual(SAMPLE_RELEASE);

    const cleanRes = await app.request('/v1/clean', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(cleanRes.status).toBe(401);

    const specsRes = await app.request('/v1/clip/site-specs');
    expect(specsRes.status).toBe(401);
  });
});
