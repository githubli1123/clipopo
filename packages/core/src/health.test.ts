import { describe, expect, it } from 'vitest';
import { buildSystemHealth, CORE_VERSION, type ClockPort } from './index.js';

describe('@clipopo/core', () => {
  it('builds deterministic health snapshot from ClockPort', () => {
    const fakeClock: ClockPort = {
      nowIso: () => '2026-12-07T00:00:00.000Z',
      nowMs: () => 1796601600000,
    };

    expect(buildSystemHealth('desktop', fakeClock)).toEqual({
      status: 'ok',
      platform: 'desktop',
      timestamp: '2026-12-07T00:00:00.000Z',
      coreVersion: CORE_VERSION,
    });
  });
});
