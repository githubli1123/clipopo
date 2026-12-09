import { and, eq } from 'drizzle-orm';
import type { DeviceInfo, DevicePlatform, UserProfile } from '@clipopo/shared';
import type { ServerDb } from '../db/client.js';
import { devices, users } from '../db/schema.js';
import type { AuthRepository, StoredUser } from './types.js';

function toDeviceInfo(row: typeof devices.$inferSelect): DeviceInfo {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    platform: row.platform as DevicePlatform,
    lastSeenAt: row.lastSeenAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export class PgAuthRepository implements AuthRepository {
  constructor(private readonly db: ServerDb) {}

  async findUserByEmail(email: string): Promise<StoredUser | null> {
    const rows = await this.db.select().from(users).where(eq(users.email, email)).limit(1);
    const row = rows[0];
    if (!row) {
      return null;
    }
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
    if (!row) {
      return null;
    }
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
  }): Promise<{ user: UserProfile; device: DeviceInfo }> {
    return this.db.transaction(async (tx) => {
      const [userRow] = await tx
        .insert(users)
        .values({
          id: input.userId,
          email: input.email,
          passwordHash: input.passwordHash,
        })
        .returning();
      if (!userRow) {
        throw new Error('Failed to insert user');
      }

      const [deviceRow] = await tx
        .insert(devices)
        .values({
          id: input.deviceId,
          userId: input.userId,
          name: input.deviceName,
          platform: input.platform,
        })
        .returning();
      if (!deviceRow) {
        throw new Error('Failed to insert device');
      }

      return {
        user: {
          id: userRow.id,
          email: userRow.email,
          createdAt: userRow.createdAt.toISOString(),
        },
        device: toDeviceInfo(deviceRow),
      };
    });
  }

  async upsertDevice(input: {
    userId: string;
    deviceId: string;
    deviceName: string;
    platform: DevicePlatform;
  }): Promise<DeviceInfo> {
    const existing = await this.db
      .select()
      .from(devices)
      .where(and(eq(devices.id, input.deviceId), eq(devices.userId, input.userId)))
      .limit(1);

    if (existing[0]) {
      const [updated] = await this.db
        .update(devices)
        .set({
          name: input.deviceName,
          platform: input.platform,
          lastSeenAt: new Date(),
        })
        .where(and(eq(devices.id, input.deviceId), eq(devices.userId, input.userId)))
        .returning();
      if (updated) {
        return toDeviceInfo(updated);
      }
    }

    const [created] = await this.db
      .insert(devices)
      .values({
        id: input.deviceId,
        userId: input.userId,
        name: input.deviceName,
        platform: input.platform,
      })
      .returning();
    if (!created) {
      throw new Error('Failed to insert device');
    }
    return toDeviceInfo(created);
  }

  async touchDevice(userId: string, deviceId: string): Promise<void> {
    await this.db
      .update(devices)
      .set({ lastSeenAt: new Date() })
      .where(and(eq(devices.id, deviceId), eq(devices.userId, userId)));
  }
}
