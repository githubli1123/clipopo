import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { ServerAppVariables } from '../http.js';
import { createRateLimitMiddleware } from './rate-limit.js';

describe('createRateLimitMiddleware', () => {
  it('enforces maxRequests per IP within window and resets after windowMs', async () => {
    let clockMs = 10_000;
    const app = new Hono<{ Variables: ServerAppVariables }>();
    app.onError((err, c) => {
      const code = (err as { code?: string }).code;
      return c.json({ ok: false, code }, code === 'RATE_LIMITED' ? 429 : 500);
    });
    app.use(
      '/login',
      createRateLimitMiddleware({
        scope: 'login',
        windowMs: 60_000,
        maxRequests: 2,
        now: () => clockMs,
      }),
    );
    app.post('/login', (c) => c.json({ ok: true }));

    const r1 = await app.request('/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.1' },
    });
    const r2 = await app.request('/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.1' },
    });
    const r3 = await app.request('/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.1' },
    });
    const rOtherIp = await app.request('/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.2' },
    });

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(rOtherIp.status).toBe(200);

    clockMs += 60_000;
    const rAfterWindow = await app.request('/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.1' },
    });
    expect(rAfterWindow.status).toBe(200);
  });
});
