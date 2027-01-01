import { buildOfflineVideoNoteMarkdown } from '@clipopo/core';
import { videoNoteMaterials } from '@clipopo/shared';
import { expect, it, vi } from 'vitest';
import { documents, creditLedger } from './db/schema.js';
import {
  app,
  session,
  conn,
  call,
  gateway,
  job,
  network,
  register,
  runner,
} from './test/ai-fixture.js';
import { upload, value } from './test/ai-requests.js';
import {
  transcriptionResponses,
  chatResponse,
  failedTranscriptions,
} from './test/dashscope-responses.js';

import { path, setup, start } from './test/video-analysis-fixture.js';

it('requires scoped files, a current version, long video consent and sufficient authorization before reserving', async () => {
  const input = await setup();
  const quote = await value(await call(path + '/estimate', input));
  expect(quote).toEqual({ credits: 2, steps: 2, completedDocId: null });
  expect((await call(path, { input, maxCredits: 1 })).status).toBe(409);
  expect((await call(path + '/estimate', input, (await register()).accessToken)).status).toBe(404);
  for (const [patch, status] of [
    [{ durationSec: 7201 }, 400],
    [{ baseVersion: 2 }, 409],
    [{ mediaId: 'v2' }, 404],
    [{ audio: [{ ...input.audio[0], byteSize: 1 }] }, 400],
    [{ audio: [{ ...input.audio[0], hash: 'f'.repeat(64) }] }, 400],
  ] as const)
    expect((await call(path, { input: { ...input, ...patch }, maxCredits: 2 })).status).toBe(
      status,
    );
  expect(await conn.db.select().from(creditLedger)).toHaveLength(0);
  const { id } = await start(input);
  expect(
    (await call('clip-jobs/' + id + '/ai', { mediaId: 'v1', stepName: 'transcript' })).status,
  ).toBe(403);
  expect(
    await value(
      await call('runner/jobs/claim', { pools: ['video'], ownerId: 'cloud:one' }, runner),
    ),
  ).toEqual({ claimed: null });
  expect(network).not.toHaveBeenCalled();
});

it('resumes only the unpaid segment and commits one timestamped revision, even with concurrent workers', async () => {
  const input = await setup();
  const { id } = await start(input);
  expect(await start(input)).toMatchObject({ id, analysis: true, status: 'queued' });
  for (const res of [
    ...transcriptionResponses(),
    ...transcriptionResponses(failedTranscriptions[0]!.output).slice(0, 4),
  ])
    network.mockResolvedValueOnce(res);
  await Promise.all([gateway.processVideos(), gateway.processVideos()]);
  expect(await job(id)).toMatchObject({
    status: 'failed',
    failedStage: 'transcript',
    credits: { consumed: 1, reserved: 0 },
  });
  expect(network).toHaveBeenCalledTimes(9);
  expect(await value(await call(path + '/estimate', input))).toMatchObject({
    credits: 1,
    steps: 1,
  });
  for (const res of transcriptionResponses()) network.mockResolvedValueOnce(res);
  await start(input);
  await gateway.processVideos();
  expect(await job(id)).toMatchObject({
    status: 'completed',
    docId: 'original',
    credits: { consumed: 2, reserved: 0 },
  });
  expect(await value(await call(path + '/estimate', { ...input, baseVersion: 2 }))).toMatchObject({
    credits: 0,
    completedDocId: 'original',
  });
  expect(network).toHaveBeenCalledTimes(14);
  const [doc] = await conn.db.select().from(documents);
  expect(doc).toMatchObject({ version: 2, previousSnapshot: { contentMd: '手写批注' } });
  expect(doc?.contentMd).toContain('[30:00](#t=1800) 你好');
  expect(doc?.contentMd).toMatch(/^手写批注/);
});

it.each(['article_clip', 'video_note'])(
  'keeps the original %s when summarizing one embedded video or receiving concurrent edits',
  async (kind) => {
    const input = await setup(kind);
    const hash = await upload(app, session, Buffer.from('frame'), 'image/jpeg');
    const { id } = await start(
      { ...input, audio: [], frames: [{ hash, byteSize: 5, startSec: 18 }], mode: 'flash' },
      20,
    );
    if (kind === 'video_note') await conn.db.update(documents).set({ version: 2 });
    network.mockResolvedValueOnce(chatResponse());
    await gateway.processVideos();
    const done = await job(id);
    expect(done.status).toBe('completed');
    const docs = await conn.db.select().from(documents);
    expect(docs).toHaveLength(2);
    expect(docs.find((d) => d.id === 'original')?.contentMd).toBe('手写批注');
    const result = docs.find((d) => d.id === done.docId);
    expect(result?.contentMd).toContain('关键步骤');
    expect(result?.contentMd).toContain('[00:18](#t=18)');
    expect(result?.assetHashes).toContain(hash);
  },
);

it('keeps the measured duration with extracted frames while leaving the source article intact', async () => {
  const input = await setup('article_clip');
  const [article] = await conn.db.select().from(documents);
  const hash = await upload(app, session, Buffer.from('frame'), 'image/jpeg');
  const frame = { hash, byteSize: 5, startSec: 18 };
  const { id } = await start(
    { ...input, durationSec: 30, audio: [], frames: [frame], mode: 'frames' },
    0,
  );
  await gateway.processVideos();
  const done = await job(id);
  expect(done.status).toBe('completed');
  const docs = await conn.db.select().from(documents);
  expect(docs.find((doc) => doc.id === input.docId)).toEqual(article);
  const note = docs.find((doc) => doc.id === done.docId)!;
  expect(videoNoteMaterials(note)).toMatchObject({
    media: { id: input.mediaId, durationSec: 30 },
    frames: [{ hash, startSec: 18 }],
  });
  expect(network).not.toHaveBeenCalled();
  expect(await conn.db.select().from(creditLedger)).toHaveLength(0);
});

it('saves frames without AI and cancels an in-flight summary without a charge or another revision', async () => {
  const input = await setup();
  const hash = await upload(app, session, Buffer.from('frame'), 'image/jpeg');
  await start(
    { ...input, audio: [], frames: [{ hash, byteSize: 5, startSec: 18 }], mode: 'frames' },
    0,
  );
  await gateway.processVideos();
  expect(network).not.toHaveBeenCalled();
  const { id } = await start(
    { ...input, baseVersion: 2, mode: 'pro', audio: [], text: '字幕' },
    20,
  );
  const pending = Promise.withResolvers<Response>();
  network.mockReturnValueOnce(pending.promise);
  const processing = gateway.processVideos();
  await vi.waitFor(() => expect(network).toHaveBeenCalledOnce());
  await value(await call('clip-jobs/' + id + '/cancel', {}));
  pending.resolve(chatResponse());
  await processing;
  expect(await job(id)).toMatchObject({
    status: 'canceled',
    credits: { reserved: 0, consumed: 0 },
  });
  expect(await conn.db.select().from(documents)).toMatchObject([{ version: 2 }]);
});

it('removes the generated missing subtitle notice but keeps the preview after ASR', async () => {
  const input = await setup();
  const hash = await upload(app, session, Buffer.from('preview'), 'image/jpeg');
  const preview = '## 画面预览\n\n![画面预览 00:18](blob://' + hash + ')\n\n[00:18](#t=18)';
  const contentMd = buildOfflineVideoNoteMarkdown({
    mediaId: input.mediaId,
    title: '演示',
    durationSec: 3600,
    sourceUrl: 'https://example.org/v',
    transcriptSource: 'none',
    segments: [],
    diagnostic: '没有平台字幕',
  }).replace('## 字幕与时间轴', preview + '\n\n## 字幕与时间轴');
  await conn.db.update(documents).set({ contentMd, assetHashes: [hash] });
  await start({ ...input, audio: input.audio.slice(0, 1) });
  for (const res of transcriptionResponses()) network.mockResolvedValueOnce(res);
  await gateway.processVideos();
  const [doc] = await conn.db.select().from(documents);
  expect(doc?.contentMd).toContain(preview);
  expect(doc?.contentMd).toContain('转写来源：语音转写');
  expect(doc?.contentMd).not.toContain('暂无可用字幕');
  expect(doc?.contentMd).toContain('语音转写与时间轴');
});
