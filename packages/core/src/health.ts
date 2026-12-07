import type { SystemHealth } from '@clipopo/shared';
import type { ClockPort } from './ports.js';

export const CORE_VERSION = '0.0.0-day0';

export function buildSystemHealth(
  platform: SystemHealth['platform'],
  clock: ClockPort,
): SystemHealth {
  return {
    status: 'ok',
    platform,
    timestamp: clock.nowIso(),
    coreVersion: CORE_VERSION,
  };
}
