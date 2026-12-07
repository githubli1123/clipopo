import { buildSystemHealth, type ClockPort } from '@clipopo/core';
import type { SystemHealth } from '@clipopo/shared';

const systemClock: ClockPort = {
  nowIso: () => new Date().toISOString(),
  nowMs: () => Date.now(),
};

export function getServerHealth(clock: ClockPort = systemClock): SystemHealth {
  return buildSystemHealth('server', clock);
}
