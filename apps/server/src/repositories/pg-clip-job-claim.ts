import { randomUUID } from 'node:crypto';
import { throwAppError, type ClaimedClipJob } from '@clipopo/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { ServerDb } from '../db/client.js';
import { clipJobs, devices } from '../db/schema.js';
import {
  canCloudClaimJob,
  canDesktopClaimJob,
  type JobSchedulerConfig,
  type SchedulableDevice,
  type SchedulableJob,
} from '../jobs/runner-scheduler.js';
import { matchEgressPolicy } from '../jobs/url-canonicalizer.js';
import {
  callerOwnerId,
  loadEgressPolicies,
  loadJobCheckpoints,
  reapExpiredLeases,
  toClipJobDto,
  type ClipJobRow,
} from './pg-clip-job-helpers.js';
import type { RunnerClaimCaller } from './types.js';

function toSchedulableJob(row: ClipJobRow): SchedulableJob {
  return {
    id: row.id,
    userId: row.userId,
    targetRunner: row.targetRunner as 'auto' | 'desktop' | 'cloud',
    targetDeviceId: row.targetDeviceId,
    failedDeviceIds: row.failedDeviceIds,
    updatedAt: row.updatedAt,
    createdAt: row.createdAt,
  };
}

export async function claimNextClipJobTx(
  db: ServerDb,
  caller: RunnerClaimCaller,
  pools: readonly ('article' | 'video')[],
  config: JobSchedulerConfig,
  now: Date,
): Promise<ClaimedClipJob | null> {
  return db.transaction(async (tx) => {
    await reapExpiredLeases(tx, now, caller.kind === 'desktop' ? caller.userId : undefined);

    let callerDevice: SchedulableDevice | undefined;
    if (caller.kind === 'desktop') {
      const [touched] = await tx
        .update(devices)
        .set({ lastSeenAt: now })
        .where(and(eq(devices.id, caller.deviceId), eq(devices.userId, caller.userId)))
        .returning();
      if (!touched) {
        throwAppError('UNAUTHORIZED', 'Device session has been revoked', { retryable: false });
      }
      callerDevice = touched;
    }

    const queuedRows = await tx
      .select()
      .from(clipJobs)
      .where(
        and(
          eq(clipJobs.status, 'queued'),
          inArray(clipJobs.pool, [...pools]),
          ...(caller.kind === 'desktop' ? [eq(clipJobs.userId, caller.userId)] : []),
        ),
      )
      .orderBy(asc(clipJobs.createdAt));
    if (queuedRows.length === 0) return null;

    const userIds = [...new Set(queuedRows.map((r) => r.userId))];
    const allDevices = await tx.select().from(devices).where(inArray(devices.userId, userIds));
    const devicesByUser = new Map<string, SchedulableDevice[]>();
    for (const dev of allDevices) {
      const list = devicesByUser.get(dev.userId) ?? [];
      list.push(dev);
      devicesByUser.set(dev.userId, list);
    }

    const activeCounts = new Map<string, number>();
    if (caller.kind === 'cloud') {
      const activeRows = await tx
        .select({ userId: clipJobs.userId })
        .from(clipJobs)
        .where(
          and(
            inArray(clipJobs.userId, userIds),
            inArray(clipJobs.pool, [...pools]),
            inArray(clipJobs.status, ['leased', 'capturing', 'processing_ai']),
          ),
        );
      for (const r of activeRows) {
        activeCounts.set(r.userId, (activeCounts.get(r.userId) ?? 0) + 1);
      }
    }

    const eligible = queuedRows
      .filter((row) => {
        const userDevs = devicesByUser.get(row.userId) ?? [];
        const sJob = toSchedulableJob(row);
        return caller.kind === 'desktop'
          ? canDesktopClaimJob({
              job: sJob,
              device: callerDevice!,
              userDevices: userDevs,
              now,
              config,
            })
          : canCloudClaimJob({ job: sJob, userDevices: userDevs, now, config });
      })
      .sort((a, b) => {
        if (caller.kind === 'cloud') {
          const diff = (activeCounts.get(a.userId) ?? 0) - (activeCounts.get(b.userId) ?? 0);
          if (diff !== 0) return diff;
        }
        return a.createdAt.getTime() - b.createdAt.getTime();
      });

    const policies = await loadEgressPolicies(tx);
    const ownerId = callerOwnerId(caller);
    const expiresAt = new Date(now.getTime() + config.leaseTtlMs);

    for (const candidate of eligible) {
      const locked = (
        await tx
          .select()
          .from(clipJobs)
          .where(and(eq(clipJobs.id, candidate.id), eq(clipJobs.status, 'queued')))
          .for('update', { skipLocked: true })
          .limit(1)
      )[0];
      if (!locked) continue;

      const leaseId = randomUUID();
      const [claimed] = await tx
        .update(clipJobs)
        .set({
          status: 'leased',
          leaseId,
          leaseOwnerId: ownerId,
          leaseExpiresAt: expiresAt,
          updatedAt: now,
        })
        .where(eq(clipJobs.id, locked.id))
        .returning();
      if (!claimed) continue;

      const checkpoints = await loadJobCheckpoints(tx, claimed.id);
      return {
        job: toClipJobDto(claimed),
        lease: { jobId: claimed.id, leaseId, ownerId, expiresAt: expiresAt.toISOString() },
        egress: matchEgressPolicy(
          claimed.canonicalUrl,
          claimed.pool as 'article' | 'video',
          policies,
        ),
        checkpoints,
        ...(claimed.cleanedResult ? { mediaWorkList: claimed.cleanedResult.media } : {}),
      };
    }

    return null;
  });
}
