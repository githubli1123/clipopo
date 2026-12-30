import { randomUUID } from 'node:crypto';
import {
  isDesktopPlatform,
  throwAppError,
  type DeviceInfo,
  type DevicePlatform,
  type UpdateDeviceRequest,
  type UserProfile,
} from '@clipopo/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { ServerDb } from '../db/client.js';
import { devices, users } from '../db/schema.js';
import { isDeviceOnline } from '../jobs/runner-scheduler.js';
import { releaseDeviceLeasesTx } from './pg-clip-job-gates.js';
import { lockUserRow } from './pg-document-helpers.js';
import type { AuthRepository, StoredUser } from './types.js';

type DbTransaction = Parameters<Parameters<ServerDb['transaction']>[0]>[0];
type DeviceRow = typeof devices.$inferSelect;

function toDeviceInfo(row: DeviceRow, onlineCtx?: { now: Date; onlineTtlMs: number }): DeviceInfo {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    platform: row.platform as DevicePlatform,
    runnerEnabled: row.runnerEnabled,
    runnerOrder: row.runnerOrder,
    ...(onlineCtx
      ? { online: isDeviceOnline(row.lastSeenAt, onlineCtx.now, onlineCtx.onlineTtlMs) }
      : {}),
    lastSeenAt: row.lastSeenAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

async function nextDesktopRunnerOrder(tx: DbTransaction, userId: string): Promise<number> {
  const rows = await tx
    .select({ runnerOrder: devices.runnerOrder })
    .from(devices)
    .where(eq(devices.userId, userId));
  let maxOrder = 0;
  for (const r of rows) {
    if (r.runnerOrder !== null && r.runnerOrder > maxOrder) {
      maxOrder = r.runnerOrder;
    }
  }
  return maxOrder + 1;
}

async function compactDesktopRunnerOrders(tx: DbTransaction, userId: string): Promise<void> {
  const rows = await tx
    .select()
    .from(devices)
    .where(eq(devices.userId, userId))
    .orderBy(asc(devices.runnerOrder), asc(devices.createdAt), asc(devices.id));

  let rank = 1;
  for (const row of rows) {
    if (!isDesktopPlatform(row.platform as DevicePlatform)) {
      if (row.runnerOrder !== null || row.runnerEnabled) {
        await tx
          .update(devices)
          .set({ runnerEnabled: false, runnerOrder: null })
          .where(and(eq(devices.id, row.id), eq(devices.userId, userId)));
      }
      continue;
    }
    if (row.runnerOrder !== rank) {
      await tx
        .update(devices)
        .set({ runnerOrder: rank })
        .where(and(eq(devices.id, row.id), eq(devices.userId, userId)));
    }
    rank += 1;
  }
}

export class PgAuthRepository implements AuthRepository {
  constructor(private readonly db: ServerDb) {}

  async findUserByEmail(email: string): Promise<StoredUser | null> {
    const rows = await this.db.select().from(users).where(eq(users.email, email)).limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      passwordHash: row.passwordHash,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async findUserById(id: string): Promise<StoredUser | null> {
    const rows = await this.db.select().from(users).where(eq(users.id, id)).limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      passwordHash: row.passwordHash,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async createUserWithDevice(input: {
    userId: string;
    email: string;
    passwordHash: string;
    deviceId: string;
    deviceName: string;
    platform: DevicePlatform;
    now?: Date;
  }): Promise<{ user: UserProfile; device: DeviceInfo }> {
    const now = input.now ?? new Date();
    const isDesktop = isDesktopPlatform(input.platform);
    return this.db.transaction(async (tx) => {
      const [userRow] = await tx
        .insert(users)
        .values({
          id: input.userId,
          email: input.email,
          passwordHash: input.passwordHash,
          createdAt: now,
        })
        .returning();
      if (!userRow) throw new Error('Failed to insert user');

      const [deviceRow] = await tx
        .insert(devices)
        .values({
          id: input.deviceId,
          userId: input.userId,
          name: input.deviceName,
          platform: input.platform,
          runnerEnabled: isDesktop,
          runnerOrder: isDesktop ? 1 : null,
          lastSeenAt: now,
          createdAt: now,
        })
        .returning();
      if (!deviceRow) throw new Error('Failed to insert device');

      return {
        user: { id: userRow.id, email: userRow.email, createdAt: userRow.createdAt.toISOString() },
        device: toDeviceInfo(deviceRow),
      };
    });
  }

  async upsertDevice(input: {
    userId: string;
    deviceId?: string;
    deviceName: string;
    platform: DevicePlatform;
    now?: Date;
  }): Promise<DeviceInfo> {
    const now = input.now ?? new Date();
    const isDesktop = isDesktopPlatform(input.platform);
    return this.db.transaction(async (tx) => {
      await lockUserRow(tx, input.userId);
      if (input.deviceId) {
        const [updated] = await tx
          .update(devices)
          .set({
            // A remembered login can still carry the old name from before a remote rename.
            lastSeenAt: now,
          })
          .where(
            and(
              eq(devices.id, input.deviceId),
              eq(devices.userId, input.userId),
              eq(devices.platform, input.platform),
            ),
          )
          .returning();
        if (updated) return toDeviceInfo(updated);
      }

      const runnerOrder = isDesktop ? await nextDesktopRunnerOrder(tx, input.userId) : null;
      const [created] = await tx
        .insert(devices)
        .values({
          // A removed device ID must never be reissued to a new session.
          id: randomUUID(),
          userId: input.userId,
          name: input.deviceName,
          platform: input.platform,
          runnerEnabled: isDesktop,
          runnerOrder,
          lastSeenAt: now,
          createdAt: now,
        })
        .returning();
      if (!created) throw new Error('Failed to insert device');
      return toDeviceInfo(created);
    });
  }

  async touchDevice(
    userId: string,
    deviceId: string,
    now = new Date(),
  ): Promise<DeviceInfo | null> {
    const [updated] = await this.db
      .update(devices)
      .set({ lastSeenAt: now })
      .where(and(eq(devices.id, deviceId), eq(devices.userId, userId)))
      .returning();
    return updated ? toDeviceInfo(updated) : null;
  }

  async isDeviceActive(userId: string, deviceId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: devices.id })
      .from(devices)
      .where(and(eq(devices.id, deviceId), eq(devices.userId, userId)))
      .limit(1);
    return Boolean(rows[0]);
  }

  async listDevices(userId: string, now: Date, onlineTtlMs: number): Promise<DeviceInfo[]> {
    const rows = await this.db
      .select()
      .from(devices)
      .where(eq(devices.userId, userId))
      .orderBy(asc(devices.runnerOrder), asc(devices.createdAt), asc(devices.id));
    return rows.map((row) => toDeviceInfo(row, { now, onlineTtlMs }));
  }

  async updateDevice(
    userId: string,
    deviceId: string,
    patch: UpdateDeviceRequest,
    now: Date,
    onlineTtlMs: number,
  ): Promise<DeviceInfo | null> {
    return this.db.transaction(async (tx) => {
      const existing = (
        await tx
          .select()
          .from(devices)
          .where(and(eq(devices.id, deviceId), eq(devices.userId, userId)))
          .limit(1)
      )[0];
      if (!existing) return null;

      const isDesktop = isDesktopPlatform(existing.platform as DevicePlatform);
      if (patch.runnerEnabled === true && !isDesktop) {
        throwAppError('INVALID_INPUT', 'Only desktop devices can enable background runner mode', {
          retryable: false,
        });
      }

      const [updated] = await tx
        .update(devices)
        .set({
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.runnerEnabled !== undefined ? { runnerEnabled: patch.runnerEnabled } : {}),
        })
        .where(and(eq(devices.id, deviceId), eq(devices.userId, userId)))
        .returning();
      return updated ? toDeviceInfo(updated, { now, onlineTtlMs }) : null;
    });
  }

  async reorderRunnerDevices(
    userId: string,
    orderedDeviceIds: readonly string[],
    now: Date,
    onlineTtlMs: number,
  ): Promise<DeviceInfo[]> {
    return this.db.transaction(async (tx) => {
      await lockUserRow(tx, userId);
      const all = await tx
        .select()
        .from(devices)
        .where(eq(devices.userId, userId))
        .orderBy(asc(devices.runnerOrder), asc(devices.createdAt), asc(devices.id));

      const desktopById = new Map(
        all.filter((d) => isDesktopPlatform(d.platform as DevicePlatform)).map((d) => [d.id, d]),
      );

      const seen = new Set<string>();
      const finalOrder: string[] = [];
      for (const id of orderedDeviceIds) {
        if (seen.has(id)) {
          throwAppError('INVALID_INPUT', `Duplicate deviceId in runner order: ${id}`, {
            retryable: false,
          });
        }
        if (!desktopById.has(id)) {
          throwAppError('INVALID_INPUT', `Device ${id} is not an owned desktop device`, {
            retryable: false,
          });
        }
        seen.add(id);
        finalOrder.push(id);
      }
      for (const d of desktopById.values()) {
        if (!seen.has(d.id)) {
          finalOrder.push(d.id);
        }
      }

      for (let i = 0; i < finalOrder.length; i += 1) {
        const id = finalOrder[i]!;
        await tx
          .update(devices)
          .set({ runnerOrder: i + 1 })
          .where(and(eq(devices.id, id), eq(devices.userId, userId)));
      }

      const refreshed = await tx
        .select()
        .from(devices)
        .where(eq(devices.userId, userId))
        .orderBy(asc(devices.runnerOrder), asc(devices.createdAt), asc(devices.id));
      return refreshed.map((row) => toDeviceInfo(row, { now, onlineTtlMs }));
    });
  }

  async revokeDevice(userId: string, deviceId: string, now: Date): Promise<number | null> {
    return this.db.transaction(async (tx) => {
      const deleted = await tx
        .delete(devices)
        .where(and(eq(devices.id, deviceId), eq(devices.userId, userId)))
        .returning({ id: devices.id });
      if (deleted.length === 0) return null;
      const released = await releaseDeviceLeasesTx(tx, userId, deviceId, now);
      await compactDesktopRunnerOrders(tx, userId);
      return released;
    });
  }
}
