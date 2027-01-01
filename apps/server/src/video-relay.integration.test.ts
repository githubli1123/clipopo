import { randomUUID } from 'node:crypto';
import {
  AuthSessionResponseSchema,
  ClaimClipJobResponseSchema,
  ClipJobDtoSchema,
  SyncPullResponseSchema,
} from '@clipopo/shared';
import { expect, it } from 'vitest';
import { creditLedger } from './db/schema.js';
import { advanceTime, app, call, conn, network, runner } from './test/ai-fixture.js';
import { upload, value } from './test/ai-requests.js';

it('relays one verified video from primary to backup to cloud after two lease expiries', async () => {
  const credentials = { email: randomUUID() + '@example.org', password: randomUUID() };
  async function device(platform: string) {
    const path = platform === 'mobile' ? 'auth/register' : 'auth/login';
    const res = await call(path, { ...credentials, platform, deviceName: platform }, '');
    return AuthSessionResponseSchema.parse(await value(res));
  }
  const phone = await device('mobile');
  const primary = await device('desktop_mac');
  const backup = await device('desktop_win');
  async function claim(token: string) {
    const res = await call('runner/jobs/claim', { pools: ['video'] }, token);
    return ClaimClipJobResponseSchema.parse(await value(res)).claimed;
  }

  const url = 'https://www.bilibili.com/video/BV1xx411c7mD';
  await value(await call('clip-jobs', { url, targetRunner: 'auto' }, phone.accessToken));
  expect(await claim(runner)).toBeNull();
  expect(await claim(backup.accessToken)).toBeNull();
  const first = (await claim(primary.accessToken))!;
  const jobId = first.job.id;
  const route = 'runner/jobs/' + jobId;
  const hash = await upload(app, primary, Buffer.from('frame'), 'image/jpeg');
  const checkpoint = {
    jobId,
    stepName: 'video_capture',
    url,
    title: '接力课程',
    durationSec: 90,
    segments: [{ startSec: 15, endSec: 20, text: '第一节' }],
    frames: [{ startSec: 35, hash }],
    blobHash: null,
    posterBlobHash: null,
  };
  const save = (token: string, leaseId: string) =>
    call(route + '/checkpoint', { leaseId, checkpoint }, token);
  await value(await save(primary.accessToken, first.lease.leaseId));

  advanceTime(61_000);
  await value(await call('devices/heartbeat', {}, backup.accessToken));
  expect(await claim(runner)).toBeNull();
  expect(await claim(primary.accessToken)).toBeNull();
  const second = (await claim(backup.accessToken))!;
  expect(second.job.id).toBe(jobId);
  expect(second.lease.leaseId).not.toBe(first.lease.leaseId);
  expect(second.checkpoints).toContainEqual(checkpoint);
  expect((await save(primary.accessToken, first.lease.leaseId)).status).toBe(409);

  advanceTime(61_000);
  expect(await claim(primary.accessToken)).toBeNull();
  expect(await claim(backup.accessToken)).toBeNull();
  const third = (await claim(runner))!;
  expect(third.job.id).toBe(jobId);
  expect(third.lease.leaseId).not.toBe(second.lease.leaseId);
  expect(third.checkpoints).toContainEqual(checkpoint);
  const finish = (token: string, leaseId: string) => call(route + '/complete', { leaseId }, token);
  expect((await finish(backup.accessToken, second.lease.leaseId)).status).toBe(409);
  const done = ClipJobDtoSchema.parse((await value(await finish(runner, third.lease.leaseId))).job);
  expect(done).toMatchObject({ id: jobId, status: 'completed' });
  const pull = await value(await call('sync/pull', undefined, phone.accessToken));
  const { docs } = SyncPullResponseSchema.parse(pull);
  expect(docs).toMatchObject([
    { id: done.docId, kind: 'video_note', version: 1, sourceUrl: url, assetHashes: [hash] },
  ]);
  expect(docs[0]?.contentMd).toContain('[00:15](#t=15) 第一节');
  expect(docs[0]?.contentMd).toContain('[00:35](#t=35)');
  expect(await conn.db.select().from(creditLedger)).toHaveLength(0);
  expect(network).not.toHaveBeenCalled();
});
