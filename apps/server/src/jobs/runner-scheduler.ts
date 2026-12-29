import type { ClipJobGateReason } from '@clipopo/shared';

export const DEFAULT_DEVICE_ONLINE_TTL_MS = 60_000;
export const DEFAULT_PRIMARY_CLAIM_GRACE_MS = 15_000;
export const DEFAULT_JOB_LEASE_TTL_MS = 60_000;
export const DEFAULT_HUMAN_TAKEOVER_LEASE_TTL_MS = 10 * 60_000;

export interface JobSchedulerConfig {
  readonly leaseTtlMs: number;
  readonly humanLeaseTtlMs: number;
  readonly deviceOnlineTtlMs: number;
  readonly primaryClaimGraceMs: number;
}

export function resolveJobSchedulerConfig(
  overrides?: Partial<JobSchedulerConfig>,
): JobSchedulerConfig {
  return {
    leaseTtlMs: overrides?.leaseTtlMs ?? DEFAULT_JOB_LEASE_TTL_MS,
    humanLeaseTtlMs: overrides?.humanLeaseTtlMs ?? DEFAULT_HUMAN_TAKEOVER_LEASE_TTL_MS,
    deviceOnlineTtlMs: overrides?.deviceOnlineTtlMs ?? DEFAULT_DEVICE_ONLINE_TTL_MS,
    primaryClaimGraceMs: overrides?.primaryClaimGraceMs ?? DEFAULT_PRIMARY_CLAIM_GRACE_MS,
  };
}

export interface SchedulableDevice {
  readonly id: string;
  readonly userId: string;
  readonly runnerEnabled: boolean;
  readonly runnerOrder: number | null;
  readonly lastSeenAt: Date;
}

export interface SchedulableJob {
  readonly id: string;
  readonly userId: string;
  readonly targetRunner: 'auto' | 'desktop' | 'cloud';
  readonly targetDeviceId: string | null;
  readonly failedDeviceIds: readonly string[];
  readonly updatedAt: Date;
  readonly createdAt: Date;
}

export function isDeviceOnline(lastSeenAt: Date, now: Date, onlineTtlMs: number): boolean {
  return now.getTime() - lastSeenAt.getTime() <= onlineTtlMs;
}

function getEligibleOnlineDesktops(
  userDevices: readonly SchedulableDevice[],
  failedDeviceIds: readonly string[],
  now: Date,
  onlineTtlMs: number,
): SchedulableDevice[] {
  const failedSet = new Set(failedDeviceIds);
  return userDevices.filter(
    (d) =>
      d.runnerEnabled &&
      d.runnerOrder !== null &&
      !failedSet.has(d.id) &&
      isDeviceOnline(d.lastSeenAt, now, onlineTtlMs),
  );
}

export function canDesktopClaimJob(params: {
  readonly job: SchedulableJob;
  readonly device: SchedulableDevice;
  readonly userDevices: readonly SchedulableDevice[];
  readonly now: Date;
  readonly config: JobSchedulerConfig;
}): boolean {
  const { job, device, userDevices, now, config } = params;
  if (job.targetRunner === 'cloud') {
    return false;
  }
  if (job.targetDeviceId !== null) {
    return job.targetDeviceId === device.id;
  }
  if (!device.runnerEnabled || device.runnerOrder === null) {
    return false;
  }
  if (job.failedDeviceIds.includes(device.id)) {
    return false;
  }

  const onlineDesktops = getEligibleOnlineDesktops(
    userDevices,
    job.failedDeviceIds,
    now,
    config.deviceOnlineTtlMs,
  );
  const higherOnline = onlineDesktops.filter(
    (d) => d.id !== device.id && d.runnerOrder !== null && d.runnerOrder < device.runnerOrder!,
  );
  if (higherOnline.length === 0) {
    return true;
  }
  const waitMs = Math.max(0, now.getTime() - job.updatedAt.getTime());
  return waitMs >= higherOnline.length * config.primaryClaimGraceMs;
}

export function canCloudClaimJob(params: {
  readonly job: SchedulableJob;
  readonly userDevices: readonly SchedulableDevice[];
  readonly now: Date;
  readonly config: JobSchedulerConfig;
}): boolean {
  const { job, userDevices, now, config } = params;
  if (job.targetRunner === 'desktop' || job.targetDeviceId !== null) {
    return false;
  }
  if (job.failedDeviceIds.includes('cloud')) {
    return false;
  }
  if (job.targetRunner === 'cloud') {
    return true;
  }

  const onlineDesktops = getEligibleOnlineDesktops(
    userDevices,
    job.failedDeviceIds,
    now,
    config.deviceOnlineTtlMs,
  );
  if (onlineDesktops.length === 0) {
    return true;
  }
  const waitMs = Math.max(0, now.getTime() - job.updatedAt.getTime());
  return waitMs >= Math.min(2, onlineDesktops.length) * config.primaryClaimGraceMs;
}

export function hasNextCascadeRunner(params: {
  readonly job: SchedulableJob;
  readonly failingRunnerId: string;
  readonly gateReason: ClipJobGateReason;
  readonly userDevices: readonly SchedulableDevice[];
  readonly now: Date;
  readonly onlineTtlMs: number;
}): boolean {
  const { job, failingRunnerId, gateReason, userDevices, now, onlineTtlMs } = params;
  if (job.targetDeviceId !== null || job.targetRunner === 'cloud') {
    return false;
  }
  const nextFailed = [...job.failedDeviceIds, failingRunnerId];
  const remainingDesktops = getEligibleOnlineDesktops(userDevices, nextFailed, now, onlineTtlMs);
  if (remainingDesktops.length > 0) {
    return true;
  }
  if (
    job.targetRunner === 'auto' &&
    !nextFailed.includes('cloud') &&
    gateReason !== 'login_required' &&
    gateReason !== 'paywall'
  ) {
    return true;
  }
  return false;
}
