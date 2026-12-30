import { throwAppError, type MobilePushPreference } from '@clipopo/shared';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import type { ServerDb } from '../db/client.js';
import { devices, mobilePushSubscriptions as subscriptions } from '../db/schema.js';
import type { MobilePushRepository } from './types.js';

export class PgMobilePushRepository implements MobilePushRepository {
  constructor(private readonly db: ServerDb) {}

  async enabled(userId: string, deviceId: string) {
    const [row] = await this.db
      .select({ id: devices.id })
      .from(subscriptions)
      .innerJoin(devices, eq(subscriptions.deviceId, devices.id))
      .where(
        and(
          eq(devices.id, deviceId),
          eq(devices.userId, userId),
          eq(devices.platform, 'mobile'),
          gt(subscriptions.expiresAt, sql`now()`),
        ),
      );
    return !!row;
  }

  async setPreference(
    userId: string,
    deviceId: string,
    expiresAt: Date,
    input: MobilePushPreference,
  ) {
    await this.db.transaction(async (tx) => {
      const [device] = await tx
        .select({ id: devices.id })
        .from(devices)
        .where(
          and(eq(devices.id, deviceId), eq(devices.userId, userId), eq(devices.platform, 'mobile')),
        )
        .for('update');
      if (!device) throwAppError('INVALID_INPUT', '仅支持当前登录的手机或平板');
      const own = eq(subscriptions.deviceId, deviceId);
      if (!input.enabled) {
        await tx.delete(subscriptions).where(own);
        return;
      }
      const { token } = input;
      const [existing] = await tx
        .update(subscriptions)
        .set({ expiresAt })
        .where(and(own, eq(subscriptions.token, token)))
        .returning({ id: subscriptions.deviceId });
      if (existing) return;
      await tx.delete(subscriptions).where(own);
      await tx
        .delete(subscriptions)
        .where(and(eq(subscriptions.token, token), lte(subscriptions.expiresAt, sql`now()`)));
      const [added] = await tx
        .insert(subscriptions)
        .values({ deviceId, token, expiresAt })
        .onConflictDoNothing()
        .returning({ id: subscriptions.deviceId });
      if (!added)
        throwAppError(
          'CONFLICT',
          '该手机仍有其他登录会话开启了推送，请先在原会话中关闭通知或移除旧设备',
        );
    });
  }
}
