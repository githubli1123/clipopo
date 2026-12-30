import { expect, it } from 'vitest';
import {
  canCloudClaimJob,
  canDesktopClaimJob,
  resolveJobSchedulerConfig,
} from './runner-scheduler.js';

it('gives each eligible desktop its own turn, skipping offline and failed devices', () => {
  const config = resolveJobSchedulerConfig();
  const start = new Date(0);
  const job = {
    id: 'job',
    userId: 'user',
    targetRunner: 'auto' as const,
    targetDeviceId: null,
    failedDeviceIds: [],
    createdAt: start,
    updatedAt: start,
  };
  const userDevices = [1, 2, 3, 4].map((runnerOrder) => ({
    id: String(runnerOrder),
    userId: 'user',
    runnerOrder,
    runnerEnabled: true,
    lastSeenAt: start,
  }));
  const atFourth = { job, config, userDevices, now: new Date(45_000) };
  expect(canDesktopClaimJob({ ...atFourth, device: userDevices[3]! })).toBe(true);
  expect(canCloudClaimJob(atFourth)).toBe(false);
  expect(canCloudClaimJob({ ...atFourth, now: new Date(60_000) })).toBe(true);
  userDevices[0]!.lastSeenAt = new Date(-60_000);
  expect(
    canCloudClaimJob({
      ...atFourth,
      now: new Date(30_000),
      job: { ...job, failedDeviceIds: ['2'] },
    }),
  ).toBe(true);
});
