import { describe, expect, it } from 'vitest';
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
});
