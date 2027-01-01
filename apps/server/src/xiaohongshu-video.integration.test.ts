import {
  ClaimClipJobResponseSchema,
  ClipJobDtoSchema,
  SubmitHtmlSnapshotResponseSchema,
  videoNoteMaterials,
  type ClaimedClipJob,
} from '@clipopo/shared';
import { expect, it } from 'vitest';
import { creditLedger, documents } from './db/schema.js';
import {
  advanceTime,
  app,
  call,
  conn,
  gateway,
  job,
  network,
  runner,
  session,
} from './test/ai-fixture.js';
import { upload, value } from './test/ai-requests.js';
import { transcriptionResponses } from './test/dashscope-responses.js';
import { start } from './test/video-analysis-fixture.js';

const url = 'https://xhslink.com/o/6EqXuKxKzON';
const finalUrl = 'https://www.rednote.com/discovery/item/66a000000000000000000001?type=video';
const html = `<div id="noteContainer">
    <div class="media-container"><div class="xgplayer"><video muted></video></div></div>
    <div id="detail-title">采集测试</div>
    <div id="detail-desc"><span class="note-text">短片拍摄过程 <a href="https://www.rednote.com/search_result?keyword=demo">#摄影</a></span></div>
  </div>`;
const hint = {
  kind: 'video',
  provider: 'xiaohongshu',
  url: 'https://sns-video-bd.xhscdn.com/clip.mp4',
  posterUrl: 'https://sns-webpic-qc.xhscdn.com/poster.jpg',
  durationSec: 30,
};
const capture = {
  stepName: 'video_capture',
  title: 'Video',
  url,
  segments: [{ startSec: 4, endSec: 6, text: '第一段' }],
  blobHash: null,
  posterBlobHash: null,
  frames: [],
};

async function claim(pool: string) {
  const res = await call('runner/jobs/claim', { pools: [pool] }, runner);
  return ClaimClipJobResponseSchema.parse(await value(res)).claimed!;
}
async function begin(source = url, overwriteDocId?: string) {
  const submitted = await value(
    await call('clip-jobs', { url: source, targetRunner: 'cloud', overwriteDocId }),
  );
  expect(submitted).toMatchObject({ code: 'ACCEPTED', job: { pool: 'article' } });
  return claim('article');
}
function send({ job, lease }: ClaimedClipJob, action: string, body?: object) {
  return call('runner/jobs/' + job.id + '/' + action, { leaseId: lease.leaseId, ...body }, runner);
}
async function clean(task: ClaimedClipJob, patch?: object) {
  const snapshot = { url: finalUrl, html, mediaHints: [hint], ...patch };
  return SubmitHtmlSnapshotResponseSchema.parse(
    await value(await send(task, 'snapshot', { snapshot })),
  );
}
function save(task: ClaimedClipJob, checkpoint: object = capture) {
  return send(task, 'checkpoint', { checkpoint: { ...checkpoint, jobId: task.job.id } });
}
async function complete(task: ClaimedClipJob) {
  return ClipJobDtoSchema.parse((await value(await send(task, 'complete'))).job);
}

it('promotes a verified video post in-place, coalesces it and relays both the post and the video without AI', async () => {
  const task = await begin();
  const id = task.job.id;
  expect((await save(task)).status).toBe(400);
  const cleaned = await clean(task);
  expect(cleaned).toMatchObject({
    outcome: 'cleaned',
    job: { id, pool: 'video', status: 'capturing', url },
    mediaWorkList: [{ id: 'm1', kind: 'video', provider: 'xiaohongshu', sourceUrl: hint.url }],
  });
  expect(await value(await call('clip-jobs', { url }))).toMatchObject({
    code: 'ACCEPTED',
    job: { id, pool: 'video' },
  });
  const summary = {
    stepName: 'ai_summary',
    mediaId: 'v1',
    modelTier: 'flash',
    text: '字幕',
    instruction: '总结',
  };
  expect((await call('clip-jobs/' + id + '/ai', summary)).status).toBe(403);
  expect((await save(task, { ...capture, url: finalUrl })).status).toBe(400);
  expect((await send(task, 'complete')).status).toBe(400);
  const posterBlobHash = await upload(app, session, Buffer.from('poster'), 'image/jpeg');
  const hash = await upload(app, session, Buffer.from('frame'), 'image/jpeg');
  const blobHash = await upload(app, session, Buffer.from('video'), 'video/mp4');
  const frames = [{ hash, startSec: 5 }];
  const cp = { ...capture, frames, posterBlobHash, blobHash };
  await value(await save(task, cp));
  advanceTime(180000);
  expect(await claim('article')).toBeNull();
  const resumed = await claim('video');
  expect(resumed.job.id).toBe(id);
  expect(resumed.mediaWorkList).toMatchObject([{ sourceUrl: hint.url }]);
  expect(resumed.checkpoints).toContainEqual({ ...cp, jobId: id });
  expect((await send(task, 'complete')).status).toBe(409);
  const done = await complete(resumed);
  expect(done.status).toBe('completed');
  const [doc] = await conn.db.select().from(documents);
  expect(doc).toMatchObject({
    kind: 'video_note',
    sourceUrl: url,
    clipRule: 'video:xiaohongshu',
    title: '采集测试',
    mediaManifest: [
      {
        id: 'v1',
        kind: 'video',
        provider: 'xiaohongshu',
        sourceUrl: url,
        posterBlobHash,
        blobHash,
        durationSec: 30,
      },
    ],
  });
  expect(doc!.contentMd).toContain('## 原帖说明\n\n> 短片拍摄过程');
  expect(doc!.contentMd).toContain('短片拍摄过程 #摄影');
  expect(doc!.contentMd).not.toContain('search_result');
  expect(doc!.contentMd.match(/media:\/\/\w+/g)).toEqual(['media://v1']);
  expect(videoNoteMaterials(doc!)).toMatchObject({ frames, text: '[00:04](#t=4) 第一段' });
  expect(await value(await call('clip-jobs', { url }))).toMatchObject({
    code: 'DUPLICATE_BOOKMARK',
    docId: doc!.id,
  });
  expect(await conn.db.select().from(creditLedger)).toHaveLength(0);
  expect(network).not.toHaveBeenCalled();
});

it.each([
  { reason: 'unrelated source', source: 'https://example.org/story', patch: {} },
  { reason: 'different note', source: finalUrl.replace('0001?', '0002?'), patch: {} },
  { reason: 'no video type', source: url, patch: { url: finalUrl.split('?')[0] } },
  {
    reason: 'decorative video',
    source: url,
    patch: { mediaHints: [{ ...hint, role: 'decorative' }] },
  },
  {
    reason: 'unknown provider',
    source: url,
    patch: { mediaHints: [{ ...hint, provider: 'other' }] },
  },
  {
    reason: 'Live Photo',
    source: url,
    patch: {
      mediaHints: [
        { kind: 'live_photo', provider: 'xiaohongshu', url: hint.posterUrl, motionUrl: hint.url },
      ],
    },
  },
])('keeps an article for $reason and rejects a video checkpoint', async ({ source, patch }) => {
  const task = await begin(source);
  const result = await clean(task, patch);
  expect(result).toMatchObject({ outcome: 'cleaned', job: { pool: 'article' } });
  expect((await save(task, { ...capture, url: source })).status).toBe(400);
  await complete(task);
  const [doc] = await conn.db.select().from(documents);
  expect(doc?.kind).toBe('article_clip');
});

it('preserves all images and video in mixed posts as an article', async () => {
  const task = await begin();
  const image = {
    kind: 'image',
    provider: 'xiaohongshu',
    url: 'https://sns-webpic-qc.xhscdn.com/photo.jpg',
  };
  const result = await clean(task, { mediaHints: [hint, image] });
  expect(result).toMatchObject({ outcome: 'cleaned', job: { pool: 'article' } });
  await complete(task);
  const [doc] = await conn.db.select().from(documents);
  expect(doc?.mediaManifest).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'video', sourceUrl: hint.url }),
      expect.objectContaining({ kind: 'image', sourceUrl: image.url }),
    ]),
  );
});

it('demands long-video consent for the measured page duration even if a capture reports less', async () => {
  const task = await begin();
  const durationSec = 7201;
  await clean(task, { mediaHints: [{ ...hint, durationSec }] });
  expect((await save(task, { ...capture, durationSec: 30 })).status).toBe(400);
  await value(await save(task, { stepName: 'video_duration', durationSec }));
  expect(await job(task.job.id)).toMatchObject({
    status: 'waiting_human',
    gateReason: 'long_video',
  });
  await value(await call('clip-jobs/' + task.job.id + '/confirm-duration', {}));
  const resumed = await claim('video');
  expect(resumed.mediaWorkList).toMatchObject([{ durationSec }]);
  await value(await save(resumed, { ...capture, durationSec }));
  expect(await complete(resumed)).toMatchObject({ status: 'completed' });
});

it('keeps existing articles as articles even when a reparse finds a standalone video', async () => {
  const task = await begin();
  await clean(task, { url: finalUrl.split('?')[0] });
  const { docId } = await complete(task);
  const next = await begin(url, docId!);
  expect(await clean(next)).toMatchObject({ job: { pool: 'article' } });
  expect(await complete(next)).toMatchObject({ status: 'completed', docId });
  const [doc] = await conn.db.select().from(documents);
  expect(doc).toMatchObject({ kind: 'article_clip', version: 2 });
});

it('requires the same confirmed post and the submitted version when overwriting video notes', async () => {
  const task = await begin();
  await clean(task);
  await value(await save(task));
  const { docId } = await complete(task);
  expect(
    (await call('clip-jobs', { url: 'https://example.org/story', overwriteDocId: docId })).status,
  ).toBe(400);
  const changed = await begin(url, docId!);
  expect(await clean(changed, { url: finalUrl.split('?')[0] })).toMatchObject({
    outcome: 'failed',
    job: { status: 'failed', errorCode: 'CONFLICT' },
  });
  const retry = await begin(url, docId!);
  expect(retry.checkpoints).toContainEqual(
    expect.objectContaining({ stepName: 'video_request', overwriteVersion: 1 }),
  );
  await conn.db.update(documents).set({ version: 2, title: '手动修改' });
  await clean(retry);
  await value(await save(retry));
  expect(await complete(retry)).toMatchObject({ status: 'failed', errorCode: 'CONFLICT' });
  const [doc] = await conn.db.select().from(documents);
  expect(doc).toMatchObject({ kind: 'video_note', version: 2, title: '手动修改' });
  const fresh = await begin(url, docId!);
  await clean(fresh);
  await value(await save(fresh));
  expect(await complete(fresh)).toMatchObject({ status: 'completed', docId });
  const [updated] = await conn.db.select().from(documents);
  expect(updated).toMatchObject({
    kind: 'video_note',
    version: 3,
    previousSnapshot: { title: '手动修改' },
  });
});

it('allows later explicit transcription without deleting the original post or retaining a stale subtitle placeholder', async () => {
  const task = await begin();
  await clean(task);
  const hash = await upload(app, session, Buffer.from('frame'), 'image/jpeg');
  await value(await save(task, { ...capture, segments: [], frames: [{ startSec: 5, hash }] }));
  const { docId } = await complete(task);
  const audio = await upload(app, session, Buffer.alloc(100), 'audio/mpeg');
  const { id } = await start({
    docId: docId!,
    baseVersion: 1,
    mediaId: 'v1',
    sourceHash: null,
    mode: 'transcript',
    durationSec: 30,
    longConfirmed: false,
    audio: [{ hash: audio, startSec: 0, byteSize: 100 }],
    frames: [],
    text: '',
  });
  for (const response of transcriptionResponses()) network.mockResolvedValueOnce(response);
  await gateway.processVideos();
  expect(await job(id)).toMatchObject({ status: 'completed', docId });
  const [doc] = await conn.db.select().from(documents);
  expect(doc!.contentMd).toContain('短片拍摄过程');
  expect(doc!.contentMd).toContain('## 语音转写与时间轴');
  expect(doc!.contentMd).not.toContain('暂无可用字幕');
});
