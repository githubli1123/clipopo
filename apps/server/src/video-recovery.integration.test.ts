import type { JobAiRequest } from '@clipopo/shared';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import type { AnalysisRun } from './ai/video-run.js';
import { processAnalyses } from './ai/video-worker.js';
import { reserve, settle } from './credits/ledger.js';
import { clipJobCheckpoints, creditLedger, documents } from './db/schema.js';
import { rollbackDocumentSnapshotTx } from './repositories/pg-document-mutations.js';
import { createPgRepositories } from './repositories/pg-repositories.js';
import {
  app,
  call,
  clock,
  config,
  conn,
  gateway,
  job,
  network,
  session,
} from './test/ai-fixture.js';
import { upload, value } from './test/ai-requests.js';
import { chatResponse, transcriptionResponses } from './test/dashscope-responses.js';
import { path, setup, start } from './test/video-analysis-fixture.js';

async function payForSegment(run: AnalysisRun, step: JobAiRequest) {
  const hold = await reserve(conn.db, {
    jobId: run.jobId,
    userId: session.user.id,
    input: step,
    config,
    analysis: run,
    now: clock(),
    deadline: new Date(clock().getTime() + 600000),
  });
  if ('cached' in hold) throw new Error('unexpected cached step');
  const checkpoint = {
    jobId: run.jobId,
    stepName: 'transcript' as const,
    mediaId: step.mediaId,
    transcript: [{ startSec: 0, endSec: 1, text: '第一段' }],
  };
  await settle(conn.db, hold.entry, checkpoint, 100, 1, clock, run);
  return checkpoint;
}

it.each(['restart', 'second reservation'])(
  'keeps the confirmed total across a price change at %s, then accepts a fresh quote',
  async (moment) => {
    const input = await setup();
    const { id } = await start(input);
    const processing = processAnalyses(conn.db, config, clock, async (run, step) => {
      if (moment === 'restart' && config.rates.asr === 2) throw new Error('simulated shutdown');
      const checkpoint = await payForSegment(run, step);
      config.rates.asr = 2;
      return checkpoint;
    });
    if (moment === 'restart') {
      await expect(processing).rejects.toThrow('simulated shutdown');
      await gateway.processVideos();
    } else await processing;
    expect(await job(id)).toMatchObject({
      status: 'failed',
      errorCode: 'CONFLICT',
      credits: { consumed: 1, reserved: 0 },
    });
    expect(network).not.toHaveBeenCalled();
    expect(await value(await call(path + '/estimate', input))).toEqual({
      credits: 2,
      steps: 1,
      completedDocId: null,
    });
    await start(input, 2);
    for (const res of transcriptionResponses()) network.mockResolvedValueOnce(res);
    await gateway.processVideos();
    expect(await job(id)).toMatchObject({
      status: 'completed',
      credits: { consumed: 3, reserved: 0 },
    });
    expect(network).toHaveBeenCalledTimes(5);
  },
);

it('only lets the current confirmation commit after an earlier worker settled the last step', async () => {
  const input = await setup();
  input.audio = input.audio.slice(0, 1);
  const { id } = await start(input);
  await processAnalyses(conn.db, config, clock, async (run, step) => {
    const result = await payForSegment(run, step);
    await createPgRepositories(conn.db).clipJobs.cancelJob(session.user.id, id, clock());
    await conn.db.update(documents).set({ contentMd: '最新批注', version: 2 });
    const retry = { ...input, baseVersion: 2 };
    expect(await value(await call(path + '/estimate', retry))).toEqual({
      credits: 0,
      steps: 1,
      completedDocId: null,
    });
    await start(retry, 0);
    await expect(payForSegment(run, step)).rejects.toMatchObject({ code: 'CONFLICT' });
    return result;
  });
  expect(await job(id)).toMatchObject({ status: 'queued', docId: null });
  await gateway.processVideos();
  expect(await job(id)).toMatchObject({
    status: 'completed',
    docId: input.docId,
    credits: { consumed: 1 },
  });
  const docs = await conn.db.select().from(documents);
  expect(docs).toHaveLength(1);
  expect(docs[0]?.contentMd).toContain('最新批注');
  expect(docs[0]?.contentMd).toContain('第一段');
  expect(network).not.toHaveBeenCalled();
});

it('ignores the late provider response of an earlier run after cancellation and immediate resubmission', async () => {
  const input = { ...(await setup()), mode: 'flash' as const, text: '字幕', audio: [] };
  const { id } = await start(input, 10);
  const pending = Promise.withResolvers<Response>();
  network.mockReturnValueOnce(pending.promise);
  const processing = gateway.processVideos();
  await vi.waitFor(() => expect(network).toHaveBeenCalledOnce());
  await createPgRepositories(conn.db).clipJobs.cancelJob(session.user.id, id, clock());
  expect(await start(input, 10)).toMatchObject({ id, status: 'queued' });
  pending.resolve(chatResponse());
  await processing;
  expect(await job(id)).toMatchObject({ status: 'queued', credits: { consumed: 0, reserved: 0 } });
  network.mockResolvedValueOnce(chatResponse());
  await gateway.processVideos();
  expect(await job(id)).toMatchObject({
    status: 'completed',
    credits: { consumed: 2, reserved: 0 },
  });
  expect(await conn.db.select().from(documents)).toMatchObject([{ version: 2 }]);
});

it.each(['deleted', 'url', 'removed cloud file'])(
  'stops before any hold or provider call if the original changed while queued (%s)',
  async (change) => {
    const input = await setup();
    const [original] = await conn.db.select().from(documents);
    const media = original!.mediaManifest[0]!;
    if (change === 'removed cloud file') {
      input.sourceHash = await upload(app, session, Buffer.from('video'), 'video/mp4');
      await conn.db
        .update(documents)
        .set({ mediaManifest: [{ ...media, blobHash: input.sourceHash }] });
    }
    const { id } = await start(input);
    await conn.db.update(documents).set({
      version: 2,
      deletedAt: change === 'deleted' ? clock() : null,
      mediaManifest:
        change === 'url' ? [{ ...media, sourceUrl: 'https://example.org/changed' }] : [media],
    });
    await gateway.processVideos();
    expect(await job(id)).toMatchObject({
      status: 'failed',
      errorCode: change === 'deleted' ? 'NOT_FOUND' : 'CONFLICT',
    });
    expect(network).not.toHaveBeenCalled();
    expect(await conn.db.select().from(creditLedger)).toHaveLength(0);
  },
);

it('releases the hold when the source disappears while the provider is running', async () => {
  const input = { ...(await setup()), mode: 'flash' as const, text: '字幕', audio: [] };
  const { id } = await start(input, 10);
  const pending = Promise.withResolvers<Response>();
  network.mockReturnValueOnce(pending.promise);
  const processing = gateway.processVideos();
  await vi.waitFor(() => expect(network).toHaveBeenCalledOnce());
  await conn.db.update(documents).set({ deletedAt: clock() });
  pending.resolve(chatResponse());
  await processing;
  expect(await job(id)).toMatchObject({
    status: 'failed',
    errorCode: 'NOT_FOUND',
    credits: { reserved: 0, consumed: 0 },
  });
});

it('offers a confirmed free copy after rollback without reviving or overwriting the old result', async () => {
  const input = await setup();
  const { id } = await start(input);
  for (const res of [...transcriptionResponses(), ...transcriptionResponses()])
    network.mockResolvedValueOnce(res);
  await gateway.processVideos();
  const rollback = await rollbackDocumentSnapshotTx(conn.db, session.user.id, input.docId, clock());
  input.baseVersion = rollback.version;
  expect(await value(await call(path + '/estimate', input))).toEqual({
    credits: 0,
    steps: 1,
    completedDocId: null,
  });
  expect((await call(path, { input, maxCredits: 2 })).status).toBe(409);
  expect(await conn.db.select().from(documents)).toMatchObject([
    { contentMd: '手写批注', version: 3 },
  ]);
  const [first, second] = await Promise.all([start(input, 0), start(input, 0)]);
  expect(first).toMatchObject({ id, status: 'completed', credits: { consumed: 2 } });
  expect(second.docId).toBe(first.docId);
  const docs = await conn.db.select().from(documents);
  expect(docs).toHaveLength(2);
  expect(docs.find((d) => d.id === first.docId)?.contentMd).toContain('[30:00](#t=1800) 你好');
  expect(docs.find((d) => d.id === input.docId)).toMatchObject({
    contentMd: '手写批注',
    version: 3,
  });
  expect(network).toHaveBeenCalledTimes(10);
  await conn.db.delete(clipJobCheckpoints).where(eq(clipJobCheckpoints.stepName, 'transcript'));
  expect((await call(path + '/estimate', input)).status).toBe(409);
});

it.each(['frames', 'flash'] as const)(
  'recovers deleted %s results into new notes with no provider call',
  async (mode) => {
    const hash = await upload(app, session, Buffer.from('frame'), 'image/jpeg');
    const input = {
      ...(await setup('article')),
      mode,
      audio: [],
      frames: [{ hash, byteSize: 5, startSec: 18 }],
    };
    const { id } = await start(input, mode === 'frames' ? 0 : 20);
    if (mode === 'flash') network.mockResolvedValueOnce(chatResponse());
    await gateway.processVideos();
    const previous = (await job(id)).docId!;
    expect(await value(await call(path + '/estimate', input))).toEqual({
      credits: 0,
      steps: 1,
      completedDocId: previous,
    });
    await conn.db.update(documents).set({ deletedAt: clock() }).where(eq(documents.id, previous));
    expect(await value(await call(path + '/estimate', input))).toEqual({
      credits: 0,
      steps: 1,
      completedDocId: null,
    });
    const restored = await start(input, 0);
    expect(restored.status).toBe('completed');
    expect(restored.docId).not.toBe(previous);
    const docs = await conn.db.select().from(documents);
    expect(docs.find((d) => d.id === previous)?.deletedAt).toEqual(clock());
    expect(docs.find((d) => d.id === restored.docId)?.assetHashes).toContain(hash);
    await conn.db.delete(documents).where(eq(documents.id, restored.docId!));
    expect(await value(await call(path + '/estimate', input))).toEqual({
      credits: 0,
      steps: 1,
      completedDocId: null,
    });
    expect((await start(input, 0)).docId).not.toBe(restored.docId);
    expect(network).toHaveBeenCalledTimes(mode === 'frames' ? 0 : 1);
  },
);
