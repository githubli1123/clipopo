import type { LoggerPort } from '@clipopo/core';
import { ClipJobNotificationSchema, type ClipJobNotification } from '@clipopo/shared';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ServerDb } from '../db/client.js';
import {
  clipJobs,
  devices,
  mobilePushQueue as queue,
  mobilePushSubscriptions as subscriptions,
} from '../db/schema.js';

const messages: Record<ClipJobNotification['status'], string> = {
  completed: '剪藏已完成',
  waiting_human: '剪藏需要在电脑上验证',
  failed: '剪藏失败，请查看任务',
};
const ticket = z.object({ status: z.literal('ok'), id: z.string().min(1) });
const failure = z.object({
  status: z.literal('error'),
  details: z.object({ error: z.string().optional() }).optional(),
});
const sent = z.object({ data: z.array(z.union([ticket, failure])) });
const receipts = z.object({
  data: z.record(z.string(), z.union([z.object({ status: z.literal('ok') }), failure])),
});

class ExpoHttpError extends Error {
  constructor(readonly status: number) {
    super('Expo HTTP ' + status);
  }
}

function reason(error: unknown) {
  if (error instanceof ExpoHttpError) return 'HTTP ' + error.status;
  if (error instanceof z.ZodError || error instanceof SyntaxError) return 'invalid response';
  if (error instanceof Error && error.name === 'TimeoutError') return 'timeout';
  return 'network error';
}

async function take(db: ServerDb) {
  return db.transaction(async (tx) => {
    await tx.delete(subscriptions).where(lte(subscriptions.expiresAt, sql`now()`));
    const rows = await tx
      .select({
        deviceId: queue.deviceId,
        jobId: queue.jobId,
        status: queue.status,
        token: subscriptions.token,
        ticketId: queue.ticketId,
      })
      .from(queue)
      .innerJoin(subscriptions, eq(queue.deviceId, subscriptions.deviceId))
      .innerJoin(devices, eq(devices.id, queue.deviceId))
      .innerJoin(clipJobs, eq(clipJobs.id, queue.jobId))
      .where(
        and(
          lte(queue.dueAt, sql`now()`),
          gt(subscriptions.expiresAt, sql`now()`),
          eq(devices.platform, 'mobile'),
          eq(clipJobs.userId, devices.userId),
          eq(queue.status, clipJobs.status),
        ),
      )
      .orderBy(queue.dueAt)
      .limit(100)
      .for('update', { of: queue, skipLocked: true });
    if (rows.length) {
      const keys = rows.map((row) => sql`(${row.deviceId},${row.jobId})`);
      await tx.delete(queue).where(sql`(device_id,job_id) IN (${sql.join(keys, sql`, `)})`);
    }
    return rows;
  });
}
type Delivery = Awaited<ReturnType<typeof take>>[number];

async function scheduleReceipt(db: ServerDb, row: Delivery, ticketId: string) {
  await db.execute(sql`
    INSERT INTO mobile_push_queue (device_id,job_id,status,ticket_id,due_at)
    SELECT s.device_id, j.id, j.status, ${ticketId}, now()+interval '15 minutes'
    FROM mobile_push_subscriptions s JOIN devices d ON d.id=s.device_id
    JOIN clip_jobs j ON j.user_id=d.user_id
    WHERE s.device_id=${row.deviceId} AND s.token=${row.token} AND s.expires_at>now()
      AND d.platform='mobile' AND j.id=${row.jobId} AND j.status=${row.status}
    ON CONFLICT DO NOTHING
  `);
}

export async function dispatchMobilePush(
  db: ServerDb,
  logger: LoggerPort,
  accessToken?: string,
  post = fetch,
) {
  const rows = await take(db);
  async function expo(path: string, body: unknown) {
    const res = await post('https://exp.host/--/api/v2/push/' + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: {
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: 'Bearer ' + accessToken } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new ExpoHttpError(res.status);
    return res.json();
  }
  async function reject(row: Delivery, issue?: z.infer<typeof failure>) {
    const expired = issue?.details?.error === 'DeviceNotRegistered';
    if (expired)
      await db
        .delete(subscriptions)
        .where(and(eq(subscriptions.deviceId, row.deviceId), eq(subscriptions.token, row.token)));
    logger.warn(expired ? 'Expo subscription expired' : 'Expo delivery unconfirmed', {
      stage: row.ticketId ? 'receipt' : 'send',
    });
  }
  const outgoing = rows.filter((row) => !row.ticketId);
  const checks = rows.filter((row) => row.ticketId);
  if (outgoing.length) {
    const payload = outgoing.map((row) => {
      const data = ClipJobNotificationSchema.parse({ jobId: row.jobId, status: row.status });
      return {
        to: row.token,
        title: 'Clipopo',
        body: messages[data.status],
        channelId: 'clip-jobs',
        ttl: 3600,
        data,
      };
    });
    let data: z.infer<typeof sent>['data'] | undefined;
    try {
      data = sent.parse(await expo('send', payload)).data;
    } catch (error) {
      logger.error('Expo push submission unconfirmed', {
        count: outgoing.length,
        reason: reason(error),
      });
    }
    if (data) {
      for (const [i, row] of outgoing.entries()) {
        const result = data[i];
        if (result?.status === 'ok') await scheduleReceipt(db, row, result.id);
        else await reject(row, result);
      }
    }
  }
  if (checks.length) {
    let data: z.infer<typeof receipts>['data'];
    try {
      data = receipts.parse(
        await expo('getReceipts', { ids: checks.map((row) => row.ticketId) }),
      ).data;
    } catch (error) {
      logger.error('Expo receipt check failed', { count: checks.length, reason: reason(error) });
      return;
    }
    for (const row of checks) {
      const result = data[row.ticketId ?? ''];
      if (result?.status !== 'ok') await reject(row, result);
    }
  }
}

export function startMobilePush(db: ServerDb, logger: LoggerPort, accessToken?: string) {
  let active: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (active) return;
    active = dispatchMobilePush(db, logger, accessToken)
      .catch(() => logger.error('Mobile push queue processing failed'))
      .finally(() => {
        active = undefined;
      });
  }, 3000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await active;
  };
}
