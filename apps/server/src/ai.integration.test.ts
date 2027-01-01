import { randomUUID } from 'node:crypto';
import {
  JobAiResponseSchema,
  ListClipJobsResponseSchema,
  SubmitClipJobResultSchema,
} from '@clipopo/shared';
import { expect, it, vi } from 'vitest';
import { releaseExpired } from './credits/ledger.js';
import { creditAccounts, creditLedger, clipJobCheckpoints } from './db/schema.js';
import { createPgRepositories } from './repositories/pg-repositories.js';
import {
  conn,
  app,
  gateway,
  session,
  config,
  clock,
  network,
  runner,
  call,
  register,
  job,
  logger,
  advanceTime,
} from './test/ai-fixture.js';
import { claimVideo, upload, value } from './test/ai-requests.js';
import {
  failedTranscriptions,
  chatResponse as response,
  transcriptionResponses,
  uploadPolicy,
} from './test/dashscope-responses.js';
const summary = {
  stepName: 'ai_summary',
  mediaId: 'm2',
  modelTier: 'flash',
  text: '字幕',
  instruction: '总结',
};
const ai = (id: string, body: object = summary) => call('clip-jobs/' + id + '/ai', body);
async function submit(url = 'https://youtu.be/' + randomUUID()) {
  const r = SubmitClipJobResultSchema.parse(
    await value(await call('clip-jobs', { url, targetRunner: 'cloud' })),
  );
  if (r.code !== 'ACCEPTED') throw Error();
  return r.job.id;
}
it('routes images, bills actual total tokens once, keeps steps independent and caps charges', async () => {
  const id = await submit();
  const hash = await upload(app, session, Buffer.from('image'), 'image/png');
  const pro = { ...summary, modelTier: 'pro', imageHashes: [hash] };
  network
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(response(0))
    .mockResolvedValueOnce(response(9999));
  const result = JobAiResponseSchema.parse(await value(await ai(id, pro)));
  expect(result.checkpoint).toMatchObject({ aiSummaryMd: '关键步骤', mediaId: 'm2' });
  expect(await value(await ai(id, pro))).toEqual(result);
  expect((await ai(id)).status).toBe(409);
  expect(network).toHaveBeenCalledTimes(1);
  const [url, init] = network.mock.calls[0]!;
  expect(url).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
  expect(init?.body).toContain('"model":"vision"');
  expect(init?.body).toContain('data:image/png;base64,');
  expect((await job(id)).credits).toEqual({ estimated: 21, reserved: 0, consumed: 6 });
  await value(await ai(id, { ...summary, mediaId: 'm5' }));
  expect((await job(id)).credits?.consumed).toBe(6);
  await value(await ai(id, { ...summary, mediaId: 'm7' }));
  expect(network.mock.calls[1]?.[1]?.body).toContain('"model":"fast"');
  expect((await job(id)).credits?.consumed).toBe(9);
  const accounts = await conn.db.select().from(creditAccounts);
  expect(accounts).toMatchObject([
    { granted: 300, expiresAt: new Date(clock().getTime() + 30 * 86400000) },
  ]);
});

it('holds available credits across jobs and cancels the open step without charging its late result', async () => {
  config.rates.grant = 5;
  const id = await submit();
  const other = await submit();
  network.mockResolvedValueOnce(response());
  await value(await ai(id));
  const deferred = Promise.withResolvers<Response>();
  network.mockReturnValueOnce(deferred.promise);
  const step = { ...summary, mediaId: 'm5' };
  const pending = ai(id, step);
  await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(2));
  const list = ListClipJobsResponseSchema.parse(await value(await call('clip-jobs')));
  expect(list.jobs.find((j) => j.id === id)).toMatchObject({
    status: 'processing_ai',
    credits: { estimated: 6, reserved: 3, consumed: 2, activeService: 'flash' },
  });
  expect((await ai(id, step)).status).toBe(409);
  expect((await ai(other)).status).toBe(403);
  const canceled = await value(await call('clip-jobs/' + id + '/cancel', {}));
  expect(canceled.job).toMatchObject({ status: 'canceled', credits: { reserved: 0, consumed: 2 } });
  expect(network.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  deferred.resolve(response());
  expect((await pending).status).toBe(409);
  expect((await ai(id, step)).status).toBe(409);
  const saved = await conn.db.select().from(clipJobCheckpoints);
  expect(saved.map((cp) => cp.stepName).sort()).toEqual([
    'ai_summary',
    'video_request',
    'video_request',
  ]);
  expect(saved.find((cp) => cp.stepName === 'ai_summary')).toMatchObject({
    jobId: id,
    mediaId: 'm2',
  });
  network.mockResolvedValueOnce(response(1));
  await value(await ai(other));
});

it('stops a pending provider request after cancellation on another server', async () => {
  const id = await submit();
  network.mockReturnValueOnce(Promise.withResolvers<Response>().promise);
  const pending = ai(id);
  await vi.waitFor(() => expect(network).toHaveBeenCalledOnce());
  const other = createPgRepositories(conn.db);
  await other.clipJobs.cancelJob(session.user.id, id, clock());
  const stop = gateway.start(logger);
  try {
    await vi.waitFor(() => expect(network.mock.calls[0]?.[1]?.signal?.aborted).toBe(true));
    expect((await pending).status).toBe(409);
    expect((await job(id)).credits).toMatchObject({ reserved: 0, consumed: 0 });
  } finally {
    await stop();
  }
});

it('serializes concurrent first holds for one account across different jobs', async () => {
  config.rates.grant = 3;
  const ids = await Promise.all([submit(), submit()]);
  const deferred = Promise.withResolvers<Response>();
  network.mockReturnValue(deferred.promise);
  const requests = ids.map((id) => Promise.resolve(ai(id)));
  try {
    await vi.waitFor(() => expect(network).toHaveBeenCalledOnce());
    expect((await Promise.race(requests)).status).toBe(403);
  } finally {
    deferred.resolve(response(2001));
  }
  expect((await Promise.all(requests)).map((r) => r.status).sort()).toEqual([200, 403]);
  expect(await conn.db.select().from(creditAccounts)).toHaveLength(1);
  expect(await conn.db.select().from(creditLedger)).toMatchObject([
    { state: 'settled', consumed: 3 },
  ]);
});

it('returns failed and timed-out holds, ignores a stale attempt during retry, and retains old content after expiry', async () => {
  const id = await submit();
  const deferred = Promise.withResolvers<Response>();
  const next = Promise.withResolvers<Response>();
  network
    .mockResolvedValueOnce(new Response(config.apiKey, { status: 502 }))
    .mockReturnValueOnce(deferred.promise)
    .mockReturnValueOnce(next.promise);
  const failure = await ai(id);
  expect(failure.status).toBe(500);
  expect(await failure.text()).not.toContain(config.apiKey);
  expect(await job(id)).toMatchObject({
    status: 'failed',
    failedStage: 'ai_summary',
    credits: { reserved: 0, consumed: 0 },
  });
  const old = ai(id);
  await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(2));
  advanceTime(601000);
  await releaseExpired(conn.db, clock());
  expect(await job(id)).toMatchObject({ status: 'failed', credits: { reserved: 0, consumed: 0 } });
  const retry = ai(id);
  await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(3));
  deferred.resolve(response());
  expect((await old).ok).toBe(false);
  expect((await job(id)).credits?.reserved).toBe(3);
  next.resolve(response());
  const result = await value(await retry);
  await value(
    await call('sync/push', {
      deviceId: session.device.id,
      docs: [
        {
          id: 'old',
          kind: 'article_clip',
          title: '旧文档',
          contentMd: '可导出正文',
          tags: [],
          sourceUrl: 'https://example.org/old',
          wordCount: 5,
          assetHashes: [],
          baseVersion: 0,
        },
      ],
    }),
  );
  advanceTime(31 * 86400000);
  expect((await ai(id, { ...summary, mediaId: 'm3' })).status).toBe(403);
  expect(await value(await ai(id))).toEqual(result);
  expect((await value(await call('sync/pull?cursor=0'))).docs).toMatchObject([
    { contentMd: '可导出正文' },
  ]);
  expect(await conn.db.select().from(creditLedger)).toMatchObject([
    { state: 'settled', consumed: 2 },
  ]);
});

it('rejects implicit, misconfigured, cross-account or malformed analysis before reserving', async () => {
  const article = await submit('https://example.org/blog');
  expect((await ai(article)).status).toBe(403);
  const id = await submit();
  const other = await register();
  const hash = await upload(app, other, Buffer.from('other'), 'image/png');
  expect((await call('clip-jobs/' + id + '/ai', summary, other.accessToken)).status).toBe(404);
  expect((await call('clip-jobs/' + id + '/ai', summary, runner)).status).toBe(401);
  expect((await ai(id, { ...summary, imageHashes: [hash] })).status).toBe(404);
  expect((await ai(id, { ...summary, modelTier: 'free' })).status).toBe(400);
  expect((await ai(id, { ...summary, instruction: '' })).status).toBe(400);
  expect((await ai(id, { stepName: 'transcript', mediaId: 'm2' })).status).toBe(400);
  config.apiKey = undefined;
  expect((await ai(id)).status).toBe(500);
  expect(await conn.db.select().from(creditAccounts)).toHaveLength(0);
  expect(network).not.toHaveBeenCalled();
});

async function audioJob() {
  const id = await submit();
  const initial = await claimVideo(app, runner, 'cloud:first');
  expect(initial.job.id).toBe(id);
  const audioBlobKey = await upload(app, session, Buffer.alloc(1048577), 'audio/mpeg');
  await value(await initial.save({ stepName: 'audio', audioBlobKey }));
  return { id, initial, audioBlobKey, body: { stepName: 'transcript', mediaId: 'm2' } };
}

it('resumes two media in one job and charges each transcript once when the second fails', async () => {
  const { id, initial, body } = await audioJob();
  const other = { ...body, mediaId: 'm3' };
  const audioBlobKey = await upload(app, session, Buffer.from('second audio'), 'audio/mpeg');
  const audio = { stepName: 'audio', mediaId: other.mediaId, audioBlobKey };
  await value(await initial.save(audio));
  for (const reply of transcriptionResponses()) network.mockResolvedValueOnce(reply);
  const first = JobAiResponseSchema.parse(await value(await ai(id, body)));
  const resumed = await claimVideo(app, runner, 'cloud:second');
  expect(resumed.job.id).toBe(id);
  expect(resumed.checkpoints).toContainEqual(first.checkpoint);
  expect(resumed.checkpoints).toContainEqual({ jobId: id, ...audio });

  network.mockResolvedValueOnce(new Response(null, { status: 502 }));
  expect((await ai(id, other)).status).toBe(500);
  expect(await job(id)).toMatchObject({
    status: 'failed',
    credits: { reserved: 0, consumed: 2 },
  });
  expect(await value(await ai(id, body))).toEqual(first);
  const replies = transcriptionResponses();
  replies[replies.length - 1] = Response.json({
    transcripts: [{ sentences: [{ begin_time: 0, end_time: 1000, text: '第二段' }] }],
  });
  for (const reply of replies) network.mockResolvedValueOnce(reply);
  const second = JobAiResponseSchema.parse(await value(await ai(id, other)));
  expect(second.checkpoint).toMatchObject({ mediaId: 'm3', transcript: [{ text: '第二段' }] });
  const final = await claimVideo(app, runner, 'cloud:third');
  expect(final.job.id).toBe(id);
  expect(final.checkpoints).toContainEqual(first.checkpoint);
  expect(final.checkpoints).toContainEqual(second.checkpoint);
  expect(await value(await ai(id, body))).toEqual(first);
  expect(await value(await ai(id, other))).toEqual(second);
  expect(network).toHaveBeenCalledTimes(11);
  expect((await job(id)).credits).toEqual({ estimated: 3, reserved: 0, consumed: 3 });
  const ledger = await conn.db.select().from(creditLedger).orderBy(creditLedger.stepKey);
  expect(ledger).toMatchObject([
    { jobId: id, stepKey: 'transcript:m2', state: 'settled', consumed: 2 },
    { jobId: id, stepKey: 'transcript:m3', state: 'settled', consumed: 1 },
  ]);
});

it.each(failedTranscriptions)('releases the ASR hold for $name', async ({ output, reason }) => {
  const { id, body } = await audioJob();
  for (const reply of transcriptionResponses(output)) network.mockResolvedValueOnce(reply);
  const failure = await ai(id, body);
  expect(failure.status).toBe(500);
  expect(await failure.json()).toMatchObject({ error: { message: reason } });
  expect(network).toHaveBeenCalledTimes(4);
  expect(await job(id)).toMatchObject({
    status: 'failed',
    failedStage: 'transcript',
    errorMessage: reason,
    credits: { estimated: 2, reserved: 0, consumed: 0 },
  });
  expect(await conn.db.select().from(creditLedger)).toMatchObject([
    { state: 'released', consumed: 0 },
  ]);
  const saved = await conn.db.select().from(clipJobCheckpoints);
  expect(saved.map((cp) => cp.stepName).sort()).toEqual(['audio', 'video_request']);
  network.mockReset();
  for (const reply of transcriptionResponses()) network.mockResolvedValueOnce(reply);
  const retry = await value(await ai(id, body));
  expect(await value(await ai(id, body))).toEqual(retry);
  expect(network).toHaveBeenCalledTimes(5);
  expect((await job(id)).credits).toEqual({ estimated: 2, reserved: 0, consumed: 2 });
});

it('bills ASR per started MiB, protects credentials, and resumes paid checkpoints under a different lease', async () => {
  const { id, initial, audioBlobKey, body } = await audioJob();
  const { save } = initial;
  expect((await save({ stepName: 'ai_summary', aiSummaryMd: '伪造' })).status).toBe(403);
  expect((await save({ stepName: 'transcript', transcript: [] })).status).toBe(403);
  network.mockResolvedValueOnce(
    Response.json({ data: { ...uploadPolicy, upload_host: 'https://example.org' } }),
  );
  expect((await ai(id, body)).status).toBe(500);
  expect(network).toHaveBeenCalledTimes(1);
  for (const reply of transcriptionResponses()) network.mockResolvedValueOnce(reply);
  const result = JobAiResponseSchema.parse(await value(await ai(id, body)));
  expect(result.checkpoint).toMatchObject({
    transcript: [{ startSec: 0.25, endSec: 4, text: '你好' }],
  });
  expect(network.mock.calls[2]?.[1]?.headers).toBeUndefined();
  expect(network.mock.calls[5]?.[1]?.headers).toBeUndefined();
  expect(network.mock.calls[3]?.[1]?.body).toContain('paraformer-v2');
  expect((await job(id)).credits).toEqual({ estimated: 2, reserved: 0, consumed: 2 });
  expect((await save({ stepName: 'audio', audioBlobKey })).status).toBe(409);
  const resumed = await claimVideo(app, runner, 'cloud:second');
  expect(resumed.lease.leaseId).not.toBe(initial.lease.leaseId);
  expect(resumed.checkpoints).toContainEqual(result.checkpoint);
  const replacement = await resumed.save({ stepName: 'audio', audioBlobKey: 'different' });
  expect(replacement.status).toBe(409);
  expect(await value(await ai(id, body))).toEqual(result);
  expect(network).toHaveBeenCalledTimes(6);
  expect((await job(id)).status).toBe('leased');
});
