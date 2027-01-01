import { randomUUID } from 'node:crypto';
import {
  AuthSessionResponseSchema,
  ClaimClipJobResponseSchema,
  ClipJobDtoSchema,
  SubmitClipJobResultSchema,
  type ClaimedClipJob,
} from '@clipopo/shared';
import { expect, it } from 'vitest';
import { documents, creditLedger } from './db/schema.js';
import {
  conn,
  app,
  session,
  network,
  runner,
  call,
  register,
  job,
  advanceTime,
} from './test/ai-fixture.js';
import { claimVideo, upload, value } from './test/ai-requests.js';

const url = 'https://www.bilibili.com/video/BV1xx411c7mD?p=2';
const capture = {
  stepName: 'video_capture',
  url,
  title: '课程',
  durationSec: 120,
  segments: [{ startSec: 50, endSec: 56, text: '欢迎观看' }],
  frames: [],
  blobHash: null,
  posterBlobHash: null,
};
async function begin(overwriteDocId?: string) {
  await value(await call('clip-jobs', { url, targetRunner: 'cloud', overwriteDocId }));
  return claimVideo(app, runner, 'cloud:one');
}
function send({ job, lease }: ClaimedClipJob, checkpoint?: object) {
  return app.request('/v1/runner/jobs/' + job.id + (checkpoint ? '/checkpoint' : '/complete'), {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + runner,
      'content-type': 'application/json',
      'x-runner-owner': lease.ownerId,
    },
    body: JSON.stringify({
      leaseId: lease.leaseId,
      ...(checkpoint ? { checkpoint: { jobId: job.id, ...checkpoint } } : {}),
    }),
  });
}
it('verifies sources and files, relays capture on lease expiry, and commits a single video note without spending credits', async () => {
  const first = await begin();
  const other = await register();
  const hash = await upload(app, other, Buffer.from('frame'), 'image/jpeg');
  expect((await send(first, { ...capture, posterBlobHash: hash })).status).toBe(400);
  expect((await send(first, { ...capture, url: url + '3' })).status).toBe(400);
  expect((await send(first, { ...capture, segments: [] })).status).toBe(400);
  await upload(app, session, Buffer.from('frame'), 'image/jpeg');
  expect((await send(first, { ...capture, blobHash: hash })).status).toBe(400);
  const video = { ...capture, frames: [{ hash, startSec: 12 }] };
  await value(await send(first, video));
  advanceTime(180000);
  const second = await claimVideo(app, runner, 'cloud:two');
  expect(second.checkpoints).toContainEqual({ ...video, jobId: first.job.id });
  expect((await send(first)).status).toBe(409);
  await value(await send(second));
  await value(await send(second));
  const docs = await conn.db.select().from(documents);
  expect(docs).toMatchObject([
    { kind: 'video_note', sourceUrl: url, version: 1, assetHashes: [hash] },
  ]);
  expect(docs[0]?.contentMd).toContain('[00:50](#t=50) 欢迎观看');
  expect(docs[0]?.contentMd).toContain('[00:12](#t=12)');
  expect(
    SubmitClipJobResultSchema.parse(await value(await call('clip-jobs', { url }))),
  ).toMatchObject({ code: 'DUPLICATE_BOOKMARK' });
  expect(await value(await call('clip-jobs', { url: url.replace('p=2', 'p=3') }))).toMatchObject({
    code: 'ACCEPTED',
  });
  expect(network).not.toHaveBeenCalled();
  expect(await conn.db.select().from(creditLedger)).toHaveLength(0);
});
it('pauses long videos until the owner confirms and rejects runner-written consent', async () => {
  const first = await begin();
  const video = { ...capture, durationSec: 7201 };
  expect((await send(first, video)).status).toBe(400);
  expect(
    (await send(first, { stepName: 'video_request', overwriteVersion: null, longConfirmed: true }))
      .status,
  ).toBe(403);
  await value(await send(first, { stepName: 'video_duration', durationSec: 7201 }));
  expect(await job(first.job.id)).toMatchObject({
    status: 'waiting_human',
    gateReason: 'long_video',
  });
  const path = 'clip-jobs/' + first.job.id + '/confirm-duration';
  expect((await call(path, {}, (await register()).accessToken)).status).toBe(404);
  await value(await call(path, {}));
  expect((await call(path, {})).status).toBe(409);
  const next = await claimVideo(app, runner, 'cloud:two');
  expect(next.checkpoints).toContainEqual(
    expect.objectContaining({ stepName: 'video_request', longConfirmed: true }),
  );
  await value(await send(next, video));
  await value(await send(next));
  expect(await job(first.job.id)).toMatchObject({ status: 'completed' });
});
it('returns a long video to the verifying desktop and replaces the original cloud stub', async () => {
  const signup = await call(
    'auth/register',
    {
      email: randomUUID() + '@example.org',
      password: randomUUID(),
      platform: 'desktop_mac',
      deviceName: 'Mac',
    },
    '',
  );
  const { accessToken, device } = AuthSessionResponseSchema.parse(await value(signup));
  const post = async (path: string, input: object) => value(await call(path, input, accessToken));
  await post('clip-jobs', { url, targetRunner: 'cloud' });
  const {
    job: { id },
    lease,
  } = await claimVideo(app, runner, 'cloud:default');
  const route = 'runner/jobs/' + id;
  const gate = await call(
    route + '/gate',
    { leaseId: lease.leaseId, gateReason: 'challenge' },
    runner,
  );
  const stub = ClipJobDtoSchema.parse((await value(gate)).job);
  expect(stub.status).toBe('waiting_human');
  expect(stub.docId).toBeTypeOf('string');
  const reparse = {
    url,
    overwriteDocId: stub.docId,
    targetRunner: 'desktop',
    targetDeviceId: device.id,
  };
  expect(await post('clip-jobs', reparse)).toMatchObject({ job: { id, status: 'waiting_human' } });
  const takeover = ClaimClipJobResponseSchema.parse(
    await post('clip-jobs/' + id + '/takeover', {}),
  ).claimed!;
  expect(await post('clip-jobs', reparse)).toMatchObject({
    job: { id, status: 'capturing', lease: { expiresAt: takeover.lease.expiresAt } },
  });
  await post(route + '/checkpoint', {
    leaseId: takeover.lease.leaseId,
    checkpoint: { jobId: id, stepName: 'video_duration', durationSec: 7201 },
  });
  await post('clip-jobs/' + id + '/confirm-duration', {});
  expect(
    (await value(await call('runner/jobs/claim', { pools: ['video'] }, runner))).claimed,
  ).toBeNull();
  const claim = await post('runner/jobs/claim', { pools: ['video'] });
  const resumed = ClaimClipJobResponseSchema.parse(claim).claimed;
  expect(resumed?.job).toMatchObject({
    id,
    targetRunner: 'desktop',
    targetDeviceId: device.id,
    docId: stub.docId,
  });
  const leaseId = resumed!.lease.leaseId;
  expect(leaseId).not.toBe(takeover.lease.leaseId);
  await post(route + '/checkpoint', {
    leaseId,
    checkpoint: { ...capture, durationSec: 7201, jobId: id },
  });
  expect((await post(route + '/complete', { leaseId })).job).toMatchObject({
    id,
    status: 'completed',
    docId: stub.docId,
  });
  expect(await conn.db.select().from(documents)).toMatchObject([
    { id: stub.docId, kind: 'video_note', version: 2, sourceUrl: url },
  ]);
  expect(await conn.db.select().from(creditLedger)).toHaveLength(0);
});
async function canceledVideoStub() {
  await value(await call('clip-jobs', { url, targetRunner: 'cloud' }));
  const { job: first, lease } = await claimVideo(app, runner, 'cloud:default');
  const gate = await call(
    'runner/jobs/' + first.id + '/gate',
    { leaseId: lease.leaseId, gateReason: 'login_required' },
    runner,
  );
  const stub = ClipJobDtoSchema.parse((await value(gate)).job);
  await value(await call('clip-jobs/' + first.id + '/cancel', {}));
  if (!stub.docId) throw Error('Expected a restricted video');
  return { docId: stub.docId, id: first.id };
}
it('retries a canceled video in its own moved stub without replacing another source', async () => {
  const { docId, id } = await canceledVideoStub();
  const changed = await call('clip-jobs', {
    url: url.replace('p=2', 'p=3'),
    overwriteDocId: docId,
  });
  expect(changed.status).toBe(400);
  const metadata = { folderPath: 'Videos', tags: ['course'] };
  await value(
    await app.request('/v1/sync/documents/' + docId + '/metadata', {
      method: 'PATCH',
      headers: {
        authorization: 'Bearer ' + session.accessToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(metadata),
    }),
  );
  const retry = await begin(docId);
  expect(retry.job.id).not.toBe(id);
  expect(retry.job.docId).toBe(docId);
  await value(await send(retry, capture));
  await value(await send(retry));
  expect(await conn.db.select().from(documents)).toMatchObject([
    { id: docId, kind: 'video_note', version: 3, previousSnapshot: null, ...metadata },
  ]);
});
it.each([
  { contentMd: 'Saved content', wordCount: 12 },
  { sourceUrl: url.replace('p=2', 'p=3') },
  { assetHashes: ['a'.repeat(64)] },
])('does not replace a video stub changed during a retry: %o', async (patch) => {
  const { docId } = await canceledVideoStub();
  const retry = await begin(docId);
  await value(await send(retry, capture));
  await conn.db.update(documents).set({ ...patch, version: 2 });
  const before = await conn.db.select().from(documents);
  await value(await send(retry));
  expectConflict(await job(retry.job.id), '原笔记已变更');
  expect(await conn.db.select().from(documents)).toEqual(before);
});
it('checks the overwrite version and saves a snapshot only on a matching revision', async () => {
  const first = await begin();
  await value(await send(first, capture));
  await value(await send(first));
  const id = (await job(first.job.id)).docId!;
  const second = await begin(id);
  await value(await send(second, { ...capture, title: '第二版' }));
  await value(await send(second));
  expect(await conn.db.select().from(documents)).toMatchObject([
    { title: '第二版', version: 2, previousSnapshot: { title: '课程' } },
  ]);
  const third = await begin(id);
  await value(await send(third, capture));
  await conn.db.update(documents).set({ version: 3, contentMd: '手写' });
  await value(await send(third));
  expect(await job(third.job.id)).toMatchObject({ status: 'failed', failedStage: 'committing' });
  expect(await conn.db.select().from(documents)).toMatchObject([{ contentMd: '手写', version: 3 }]);
});

async function complete(checkpoint: object, overwriteDocId?: string) {
  const claimed = await begin(overwriteDocId);
  await value(await send(claimed, checkpoint));
  await value(await send(claimed));
  return job(claimed.job.id);
}

function expectConflict(result: Awaited<ReturnType<typeof complete>>, message: string) {
  expect(result).toMatchObject({
    status: 'failed',
    failedStage: 'committing',
    errorCode: 'CONFLICT',
  });
  expect(result.status === 'failed' && result.errorMessage).toContain(message);
}

it('rejects a different file at the same URL and every downgrade without rotating version or snapshot', async () => {
  const first = await complete(capture);
  const id = first.docId!;
  const [blobHash, replacement, posterBlobHash, still, other] = await Promise.all(
    ['video', 'replacement', 'poster', 'still', 'other'].map((label, index) =>
      upload(app, session, Buffer.from(label), index < 2 ? 'video/mp4' : 'image/jpeg'),
    ),
  );
  const frames = [
    { hash: still, startSec: 12 },
    { hash: other, startSec: 75 },
  ];
  const full = {
    ...capture,
    title: '完整版本',
    blobHash,
    posterBlobHash,
    frames,
    segments: [...capture.segments, { startSec: 70, endSec: 75, text: '第二段' }],
  };
  expect(await complete(full, id)).toMatchObject({ status: 'completed', docId: id });
  const before = await conn.db.select().from(documents);
  expect(before).toMatchObject([
    {
      version: 2,
      syncSeq: 2,
      previousSnapshot: { title: '课程', version: 1 },
      mediaManifest: [{ blobHash, posterBlobHash }],
    },
  ]);
  for (const [patch, message] of [
    [{ blobHash: replacement }, '原片已变化'],
    [{ blobHash: null }, '未获取已保存的原片'],
    [{ posterBlobHash: null }, '未获取封面'],
    [{ durationSec: undefined }, '未获取媒体时长'],
    [{ segments: [] }, '未获取已有字幕'],
    [{ segments: capture.segments }, '字幕时间点更少'],
    [{ frames: [] }, '画面更少'],
    [{ frames: frames.slice(0, 1) }, '画面更少'],
    [{ frames: frames.map((frame) => ({ ...frame, hash: still })) }, '画面更少'],
    [{ ...capture, segments: [], frames: frames.slice(0, 1) }, '未获取已保存的原片'],
  ] as const) {
    const result = await complete({ ...full, ...patch, title: '不完整版本' }, id);
    expectConflict(result, message);
    expect(await conn.db.select().from(documents)).toEqual(before);
  }
  expect(await complete({ ...full, title: '新标题' }, id)).toMatchObject({
    status: 'completed',
    docId: id,
  });
  expect(await conn.db.select().from(documents)).toMatchObject([
    {
      syncSeq: 3,
      version: 3,
      title: '新标题',
      previousSnapshot: {
        title: '完整版本',
        version: 2,
        contentMd: before[0]!.contentMd,
        assetHashes: before[0]!.assetHashes,
      },
    },
  ]);
});

it('checks the actual media source and protects analysis added to a video note', async () => {
  const { docId } = await complete(capture);
  const [source] = await conn.db.select().from(documents);
  await conn.db.update(documents).set({
    mediaManifest: [{ ...source!.mediaManifest[0]!, sourceUrl: url.replace('p=2', 'p=3') }],
    version: 2,
  });
  expectConflict(await complete(capture, docId!), '同一媒体');
  for (const heading of ['语音转写与时间轴', '关键帧与时间点', 'Flash 视频总结', 'Pro 视频总结']) {
    const contentMd = source!.contentMd + '\n\n## ' + heading + '\n\n已保存的内容';
    await conn.db
      .update(documents)
      .set({ mediaManifest: source!.mediaManifest, contentMd, version: 3 });
    expectConflict(await complete(capture, docId!), '已有的分析结果');
    expect(await conn.db.select().from(documents)).toMatchObject([
      { version: 3, contentMd, previousSnapshot: null },
    ]);
  }
});

it('reports independently missing subtitles, the original file, and limited video frames', async () => {
  const hash = await upload(app, session, Buffer.from('first decoded frame'), 'image/jpeg');
  const first = await complete({ ...capture, segments: [], frames: [{ hash, startSec: 16 }] });
  expect(first.degradedReasons).toEqual(['未获取平台字幕', '原片未上云', '仅获取 1 张视频画面']);
  const repeated = await complete(
    {
      ...capture,
      frames: [
        { hash, startSec: 16 },
        { hash, startSec: 26 },
      ],
    },
    first.docId!,
  );
  expect(repeated.degradedReasons).toEqual(['原片未上云', '仅获取 1 张视频画面']);
  const second = await upload(app, session, Buffer.from('later frame'), 'image/jpeg');
  const frames = [
    { hash, startSec: 16 },
    { hash: second, startSec: 80 },
  ];
  expect((await complete({ ...capture, frames }, first.docId!)).degradedReasons).toEqual([
    '原片未上云',
  ]);
  const blobHash = await upload(app, session, Buffer.from('original'), 'video/mp4');
  expect(
    (await complete({ ...capture, frames, blobHash }, first.docId!)).degradedReasons,
  ).toBeUndefined();
});

it('reports missing frames for a video with subtitles but never requires video frames for a podcast', async () => {
  const blobHash = await upload(app, session, Buffer.from('video'), 'video/mp4');
  const first = await begin();
  const hash = await upload(app, session, Buffer.from('end frame'), 'image/jpeg');
  for (const times of [[16.1, 16.9], [120], [85, 15]]) {
    expect(
      (await send(first, { ...capture, frames: times.map((startSec) => ({ hash, startSec })) }))
        .status,
    ).toBe(400);
  }
  await value(await send(first, { ...capture, blobHash }));
  await value(await send(first));
  expect((await job(first.job.id)).degradedReasons).toEqual(['未获取视频画面']);
  const podcast = 'https://www.xiaoyuzhoufm.com/episode/639abec12345678901234567';
  await value(await call('clip-jobs', { url: podcast, targetRunner: 'cloud' }));
  const audio = await claimVideo(app, runner, 'cloud:one');
  const audioHash = await upload(app, session, Buffer.from('podcast'), 'audio/mpeg');
  await value(await send(audio, { ...capture, url: podcast, blobHash: audioHash, segments: [] }));
  await value(await send(audio));
  expect((await job(audio.job.id)).degradedReasons).toEqual(['未获取平台字幕']);
});
