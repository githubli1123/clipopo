import { describe, expect, it, vi } from 'vitest';
import { ClipJobNotificationSchema, type CloudDocument } from '@clipopo/shared';
import {
  emptyLibrary,
  mobileClient,
  serverOrigin,
  signIn,
  SessionExpired,
  type Session,
} from './api';
import { organize, libraryRows } from './library';
import { pendingShares, submitShare } from './shares';
import { summarizeNote } from './reader/video-summary';
import { playbackReply, readingHtml, timelineTrack } from './reader/html';

const network = vi.hoisted(() => vi.fn<(url: string, opts: RequestInit) => Promise<Response>>());
vi.mock('expo/fetch', () => ({ fetch: network }));

const now = '2026-12-30T02:30:00.000Z';
const session: Session = {
  user: { id: 'u', email: 'reader@example.org', createdAt: now },
  device: {
    id: 'mobile',
    platform: 'mobile',
    name: 'iPad',
    userId: 'u',
    createdAt: now,
    lastSeenAt: now,
  },
  origin: 'https://example.org',
  accessToken: 'test-token',
};
const api = mobileClient(session);
const doc: CloudDocument = {
  id: 'd1',
  userId: 'u',
  title: '示例',
  kind: 'article_clip',
  contentMd: 'hello',
  folderPath: '工作',
  tags: ['笔记'],
  sourceUrl: null,
  author: null,
  publishedAt: null,
  clipRule: null,
  wordCount: 1,
  assetHashes: [],
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
  version: 1,
  syncSeq: 3,
};
const queuedJob = (url: string) => ({
  id: 'j',
  userId: 'u',
  url,
  canonicalUrl: url,
  customInstruction: null,
  targetRunner: 'auto',
  pool: 'article',
  status: 'queued',
  docId: null,
  createdAt: now,
  updatedAt: now,
});
const ack = { id: doc.id, version: 2, syncSeq: 4, updatedAt: now };
const reply = (value: unknown) =>
  network.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, traceId: 'test', value })));

describe('mobile HTTP boundary', () => {
  it('rejects credential-bearing URLs, paths and cleartext remote hosts', () => {
    expect(serverOrigin('https://example.org/')).toBe('https://example.org');
    expect(serverOrigin('http://10.0.2.2:8788')).toBe('http://10.0.2.2:8788');
    for (const url of [
      'https://u@example.org',
      'http://example.org',
      'https://example.org/a',
      'javascript:alert(1)',
    ])
      expect(() => serverOrigin(url)).toThrow();
  });

  it('commits only a complete pull and refuses stalled cursors or another account', async () => {
    const before = emptyLibrary();
    reply({ docs: [doc], hasMore: true, nextCursor: 3 });
    reply({ docs: [{ ...doc, ...ack, title: '新版' }], hasMore: false, nextCursor: 4 });
    const after = await api.pull(before);
    expect(after.docs.get('d1')?.title).toBe('新版');
    expect(before.docs.size).toBe(0);
    reply({ docs: [], hasMore: true, nextCursor: 4 });
    await expect(api.pull(after)).rejects.toThrow('进度');
    reply({ docs: [{ ...doc, userId: 'another' }], hasMore: false, nextCursor: 5 });
    await expect(api.pull(after)).rejects.toThrow('其他账号');
  });

  it('uses the server bookmark decision and sends the chosen overwrite id only on confirmation', async () => {
    const url = 'https://example.org/story';
    reply({ code: 'DUPLICATE_BOOKMARK', docId: 'd1' });
    expect(await api.submit(url)).toEqual({ code: 'DUPLICATE_BOOKMARK', docId: 'd1' });
    expect(network).toHaveBeenLastCalledWith(
      'https://example.org/v1/clip-jobs',
      expect.objectContaining({
        body: JSON.stringify({ url, targetRunner: 'auto' }),
      }),
    );
    reply({ code: 'ACCEPTED', job: queuedJob(url) });
    await api.submit(url, 'd1');
    expect(network.mock.lastCall?.[1].body).toContain('"overwriteDocId":"d1"');
  });

  it('never includes body edits in an organization request, checks versions and restore acks', async () => {
    reply({ ack });
    await api.change(doc.id, organize(doc, '工作/阅读/书单', '笔记'));
    expect(network.mock.lastCall?.[1].body).toBe('{"folderPath":"工作/阅读/书单"}');
    expect(network.mock.lastCall?.[1].method).toBe('PATCH');
    reply({
      synced: [],
      conflicts: [{ id: doc.id, reason: 'VERSION_MISMATCH', serverDoc: doc }],
      rejected: [],
    });
    await expect(api.remove(doc)).rejects.toThrow('刷新');
    expect(network.mock.lastCall?.[1].body).toContain('"baseVersion":1');
    expect(network.mock.lastCall?.[1].body).toContain('"deleted":true');
    reply({ restored: [], notFound: ['d1'] });
    await expect(api.restore('d1')).rejects.toThrow('保留期');
  });

  it('validates registration and the returned device before saving a session', async () => {
    const { origin, ...payload } = session;
    const login = (password: string) => signIn(origin, session.user.email, password, 'iPad', '');
    await expect(login('1234')).rejects.toThrow('注册密码');
    reply(payload);
    expect(await login('example12345')).toEqual(session);
    expect(network.mock.lastCall?.[0]).toBe(origin + '/v1/auth/register');
    reply({ ...payload, device: { ...payload.device, userId: 'other' } });
    await expect(login('example12345')).rejects.toThrow();
  });

  it('loads only the selected page of jobs and detects a stalled cursor', async () => {
    reply({ jobs: [], nextCursor: 'older' });
    expect((await api.jobs()).nextCursor).toBe('older');
    reply({ jobs: [], nextCursor: 'older' });
    await expect(api.jobs('older')).rejects.toThrow('重复分页');
    expect(network.mock.lastCall?.[0]).toContain('limit=50&cursor=older');
  });

  it('signals expired sessions and rejects malformed response bodies', async () => {
    network.mockResolvedValueOnce(new Response('', { status: 401 }));
    await expect(api.jobs()).rejects.toBeInstanceOf(SessionExpired);
    reply({ jobs: [{ id: 'incomplete' }], nextCursor: null });
    await expect(api.jobs()).rejects.toThrow('格式');
  });
});

describe('mobile library', () => {
  it('respects folder limits, supports root moves and deduplicates tags', () => {
    expect(organize(doc, '', '书，书, 兴趣')).toEqual({ folderPath: null, tags: ['书', '兴趣'] });
    expect(() => organize(doc, 'a/b/c/d', '')).toThrow('三层');
    expect(() => organize(doc, '../c', '')).toThrow();
    expect(organize(doc, '工作', '笔记')).toEqual({});
  });

  it('searches Markdown and metadata and respects trash expiry', () => {
    const deleted = { ...doc, id: 'd2', deletedAt: now };
    const rows = [doc, deleted];
    expect(libraryRows(rows, false, 'HELLO')).toEqual([doc]);
    expect(libraryRows(rows, false, '笔记')).toEqual([doc]);
    expect(libraryRows(rows, true, '工作', Date.parse(now))).toEqual([deleted]);
    expect(libraryRows(rows, true, '', Date.parse(now) + 30 * 86400000)).toEqual([]);
  });

  it('keeps playback controls when there is no signed Live Photo cover to return to', () => {
    const motionBlobHash = 'b'.repeat(64);
    const html = readingHtml(
      {
        ...doc,
        contentMd: '![实况](media://m1)',
        mediaManifest: [
          {
            id: 'm1',
            kind: 'live_photo',
            sourceUrl: 'https://example.org/live',
            blobHash: 'a'.repeat(64),
            motionBlobHash,
            status: 'local',
          },
        ],
      },
      new Map([[motionBlobHash, 'https://assets.test/motion']]),
    );
    expect(html).toContain('<video controls playsinline preload="metadata"');
    expect(html).not.toContain('data-live-photo');
  });

  it('renders only signed media in document order, highlights code and supports time jumps and MathML', () => {
    const a = 'a'.repeat(64),
      b = 'b'.repeat(64),
      v = 'c'.repeat(64);
    const urls = new Map([
      [a, 'https://assets.test/a?x=1&y=2'],
      [b, 'https://assets.test/motion'],
      [v, 'https://assets.test/movie'],
    ]);
    const html = readingHtml(
      {
        ...doc,
        title: '<script>bad</script>',
        contentMd: [
          '![实况](media://m1)',
          '![图](blob://' + a + ')',
          '![视频](media://m2)',
          '[00:12](#t=12)',
          '| A | B |\n|--|--|\n|1|2|',
          '```js\nconst value = 2\n```',
          '$a^2$',
          '![追踪](https://tracking.test/spy)',
          '[坏链接](javascript:alert(1))',
          '<img src=x onerror=bad()>',
        ].join('\n\n'),
        mediaManifest: [
          {
            id: 'm2',
            kind: 'video',
            sourceUrl: 'https://example.org/movie',
            posterBlobHash: a,
            blobHash: v,
            status: 'local',
          },
          {
            id: 'm1',
            kind: 'live_photo',
            sourceUrl: 'https://example.org/live',
            blobHash: a,
            motionBlobHash: b,
            status: 'local',
          },
        ],
      },
      urls,
    );
    expect(html.indexOf('https://assets.test/motion')).toBeLessThan(
      html.indexOf('https://assets.test/movie'),
    );
    expect(html.match(/data-live-photo/g)).toHaveLength(1);
    expect(html).toMatch(
      /<video [^>]*data-live-photo preload="none"[^>]*src="https:\/\/assets\.test\/motion"/,
    );
    expect(html).toMatch(/<video [^>]*preload="metadata"[^>]*src="https:\/\/assets\.test\/movie"/);
    expect(html.match(/data-seekable/g)).toHaveLength(1);
    expect(html).toMatch(/<video [^>]*data-seekable[^>]*src="https:\/\/assets\.test\/movie"/);
    for (const text of [
      '<table>',
      'hljs-keyword',
      '<math',
      'data-time="12"',
      'poster="https://assets.test/a?x=1&amp;y=2"',
      'playsinline',
      'https://assets.test/movie',
    ])
      expect(html).toContain(text);
    for (const text of ['<script', '<img src=x', 'tracking.test', 'javascript:', 'test-token'])
      expect(html).not.toContain(text);
  });
});

describe('mobile video timestamps', () => {
  const video = {
    id: 'v1',
    kind: 'video' as const,
    status: 'remote_only' as const,
    sourceUrl: 'https://www.bilibili.com/video/BV123?p=2&t=3',
  };
  const note: CloudDocument = {
    ...doc,
    kind: 'video_note',
    mediaManifest: [video],
    contentMd: '[00:12](#t=12.5)\n\n![视频](media://v1)',
  };

  it('offers an explicit external time link for a remote video, without loading the source', () => {
    const frame = 'd'.repeat(64);
    const html = readingHtml(
      { ...note, contentMd: note.contentMd + '\n\n![画面预览 00:12](blob://' + frame + ')' },
      new Map([[frame, 'https://assets.test/frame']]),
    );
    expect(html).toContain(
      '<a href="https://www.bilibili.com/video/BV123?p=2&amp;t=12">00:12 · 打开来源 ↗</a>',
    );
    expect(html).toContain('src="https://assets.test/frame"');
    expect(html).not.toMatch(/<video|<script|<button|src="https:\/\/www\.bilibili/);
    const vimeo = readingHtml({ ...note, sourceUrl: 'https://vimeo.com/123#old' }, new Map());
    expect(vimeo).toContain('href="https://vimeo.com/123#t=12s">00:12 · 打开来源 ↗');
  });

  it('seeks the signed original inline and never substitutes an external link on URL failure', () => {
    const hash = 'a'.repeat(64);
    const saved = { ...video, status: 'local' as const, blobHash: hash };
    const stored = { ...note, mediaManifest: [saved] };
    const html = readingHtml(stored, new Map([[hash, 'https://assets.test/video']]));
    expect(html).toContain('<button data-time="12.5">00:12</button>');
    expect(html).toContain('data-seekable src="https://assets.test/video"');
    expect(html).not.toContain('00:12 · 打开来源');
    expect(readingHtml(stored, new Map())).toContain('<p>00:12</p>');
    const multiple = readingHtml(
      {
        ...stored,
        mediaManifest: [saved, { ...saved, id: 'v2' }],
        contentMd: note.contentMd + '\n\n![另一个视频](media://v2)',
      },
      new Map([[hash, 'https://assets.test/video']]),
    );
    expect(multiple.match(/<video /g)).toHaveLength(2);
    expect(multiple).toContain('<p>00:12</p>');
    expect(multiple).not.toContain('data-seekable');
  });

  it('binds expiry only to the unique signed track, never its Live Photo neighbor', () => {
    const motion = 'd'.repeat(64);
    const saved = { ...video, status: 'local' as const, blobHash: 'a'.repeat(64) };
    const live = { ...saved, id: 'l1', kind: 'live_photo' as const, motionBlobHash: motion };
    const urls = new Map([
      [saved.blobHash, 'https://assets.test/video'],
      [motion, 'https://assets.test/motion'],
    ]);
    const stored = {
      ...note,
      contentMd: '![实况](media://l1)\n\n' + note.contentMd,
      mediaManifest: [live, saved],
    };
    const html = readingHtml(stored, urls, now);
    expect(timelineTrack(stored)).toBe(saved);
    expect(html.match(/data-expires=/g)).toHaveLength(1);
    expect(html).toContain(
      'data-expires="' + Date.parse(now) + '" data-seekable src="https://assets.test/video"',
    );
    for (const mediaManifest of [[live], [video], [saved, { ...saved, id: 'v2' }]]) {
      const copy = { ...stored, mediaManifest };
      expect(timelineTrack(copy)?.blobHash).toBeUndefined();
      expect(readingHtml(copy, urls, now)).not.toContain('data-expires');
    }
  });

  it('replies with only the new web address and expiry, returning errors as data', () => {
    const signed = { url: 'https://assets.test/new?q=1', expiresAt: now, byteSize: 128 };
    expect(playbackReply(signed)).toBe(
      'window.clipopoPlayback?.({"url":"https://assets.test/new?q=1","expires":' +
        Date.parse(now) +
        '});true;',
    );
    for (const url of ['javascript:alert(1)', 'https://user:pass@assets.test/media'])
      expect(playbackReply({ ...signed, url })).toContain('"url":null');
    const error = '原片不可用 "\n';
    expect(playbackReply({ error })).toBe(
      'window.clipopoPlayback?.(' + JSON.stringify({ error }) + ');true;',
    );
  });

  it('keeps plain timestamps when the media or web destination is ambiguous or unsafe', () => {
    const bad = { ...video, sourceUrl: 'https://user:pass@youtu.be/demo' };
    const changes: Partial<CloudDocument>[] = [
      { mediaManifest: [bad], sourceUrl: 'javascript:alert(1)' },
      { mediaManifest: [{ ...video, sourceUrl: 'file:///movie.mp4' }] },
      { mediaManifest: [video, { ...video, id: 'v2' }] },
      { mediaManifest: [{ ...video, role: 'decorative' }] },
      { mediaManifest: [] },
      { kind: 'article_clip' },
      { contentMd: '[00:12](#t=12)\n\n`![视频](media://v1)`' },
    ];
    for (const change of changes) {
      const html = readingHtml({ ...note, ...change }, new Map());
      expect(html).toContain('<p>00:12</p>');
      expect(html).not.toMatch(/data-time=|00:12 · 打开来源|javascript:|user:pass|file:\/\//);
    }
  });
});

describe('system shares', () => {
  const row = {
    id: 'BC57F6B9-0D76-4A52-84B0-2C967C487133',
    origin: session.origin,
    userId: session.user.id,
    url: 'https://example.org/share',
    createdAt: Date.now(),
    state: 'failed' as const,
    detail: 'offline',
  };
  it('requires the same server and account, a web URL and a valid duplicate document', () => {
    const list = (change: object) =>
      pendingShares(JSON.stringify([{ ...row, ...change }]), session);
    expect(list({})).toEqual([row]);
    for (const change of [
      { userId: 'other' },
      { origin: 'https://other.example.org' },
      { state: 'duplicate' },
      { url: 'file:///a' },
    ]) {
      expect(() => list(change)).toThrow();
    }
  });
  it('leaves active or unconfirmed shares alone', async () => {
    const resolve = vi.fn();
    const submit = vi.fn().mockRejectedValue(new Error('offline'));
    await expect(submitShare({ ...row, state: 'queued' }, { submit }, resolve)).rejects.toThrow(
      '系统正在提交',
    );
    expect(submit).not.toHaveBeenCalled();
    await expect(submitShare(row, { submit }, resolve)).rejects.toThrow('offline');
    expect(resolve).not.toHaveBeenCalled();
  });
  it('persists a duplicate on retry and only clears on accepted overwrite', async () => {
    const resolve = vi.fn();
    reply({ code: 'DUPLICATE_BOOKMARK', docId: 'd1' });
    await submitShare(row, api, resolve);
    expect(resolve).toHaveBeenLastCalledWith(row.id, 'd1');
    expect(network.mock.lastCall?.[1].body).not.toContain('overwriteDocId');
    reply({ code: 'ACCEPTED', job: queuedJob(row.url) });
    await submitShare({ ...row, state: 'duplicate', docId: 'd1' }, api, resolve);
    expect(network.mock.lastCall?.[1].body).toContain('"overwriteDocId":"d1"');
    expect(resolve).toHaveBeenLastCalledWith(row.id, null);
  });
});

describe('task notifications', () => {
  it('allows only job ID and status and keeps the device implicit', async () => {
    const data = { jobId: 'j1', status: 'waiting_human' };
    expect(ClipJobNotificationSchema.parse(data)).toEqual(data);
    expect(
      ClipJobNotificationSchema.safeParse({ ...data, url: 'https://example.org' }).success,
    ).toBe(false);
    expect(ClipJobNotificationSchema.safeParse({ ...data, status: 'queued' }).success).toBe(false);
    const token = 'ExpoPushToken[mobile_unittest]';
    reply({ enabled: true });
    await api.setPush({ enabled: true, token });
    expect(network.mock.lastCall?.[1].body).toBe(JSON.stringify({ enabled: true, token }));
    reply({ enabled: false });
    await api.setPush({ enabled: false });
    expect(network.mock.lastCall?.[1].body).toBe('{"enabled":false}');
  });

  it('rejects stale acknowledgments and refuses a different task or account on tap', async () => {
    reply({ enabled: false });
    await expect(
      api.setPush({ enabled: true, token: 'ExpoPushToken[mobile_unittest]' }),
    ).rejects.toThrow('未确认');
    const url = 'https://example.org/a';
    const job = { ...queuedJob(url), status: 'completed', docId: 'd' };
    reply({ job });
    await expect(api.job('k')).rejects.toThrow('通知不符');
    reply({ job: { ...job, userId: 'other' } });
    await expect(api.job('j')).rejects.toThrow('其他账号');
  });
});

it('requires a matching server receipt before confirming an AI cancellation', async () => {
  const url = 'https://youtu.be/example';
  const job = {
    ...queuedJob(url),
    targetRunner: 'cloud',
    pool: 'video',
    status: 'processing_ai',
    credits: { activeService: 'pro', estimated: 12, reserved: 9, consumed: 2 },
  };
  reply({ jobs: [job], nextCursor: null });
  expect((await api.jobs()).jobs[0]?.credits).toEqual(job.credits);
  reply({ job });
  await expect(api.cancelJob('j')).rejects.toThrow('未获确认');
  const canceled = {
    ...job,
    status: 'canceled',
    credits: { estimated: 12, reserved: 0, consumed: 2 },
  };
  reply({ job: { ...canceled, userId: 'other' } });
  await expect(api.cancelJob('j')).rejects.toThrow('其他账号');
  reply({ job: canceled });
  await expect(api.cancelJob('k')).rejects.toThrow('未获确认');
  reply({ job: canceled });
  await expect(api.cancelJob('j')).resolves.toEqual(canceled);
  expect(network.mock.lastCall?.[0]).toBe('https://example.org/v1/clip-jobs/j/cancel');
  expect(network.mock.lastCall?.[1].method).toBe('POST');
});

describe('summaries from a synced video note', () => {
  const hash = 'c'.repeat(64);
  const url = 'https://example.org/clip';
  const note: CloudDocument = {
    ...doc,
    kind: 'video_note',
    assetHashes: [hash],
    mediaManifest: [
      { id: 'v1', kind: 'video', status: 'remote_only', durationSec: 70, sourceUrl: url },
    ],
    contentMd:
      '![演示](media://v1)\n\n私人笔记\n\n## 画面预览\n\n![画面预览 00:10](blob://' +
      hash +
      ')\n\n[00:10](#t=10)\n\n## 字幕与时间轴\n\n暂无字幕',
  };
  const asset = {
    url: 'https://example.org/signed',
    mimeType: 'image/jpeg',
    expiresAt: now,
    byteSize: 73,
  };
  const quote = { credits: 7, steps: 1, completedDocId: null };
  it('confirms the quoted maximum with the exact material and never posts when canceled', async () => {
    network.mockReset();
    const signal = new AbortController().signal;
    reply(asset);
    reply(quote);
    await summarizeNote(
      note,
      api,
      'flash',
      (msg) => {
        expect(msg).toContain('7 积分');
        return Promise.resolve(false);
      },
      signal,
    );
    expect(network).toHaveBeenCalledTimes(2);
    reply(asset);
    reply(quote);
    reply({ job: { ...queuedJob(url), pool: 'video', analysis: true } });
    expect(await summarizeNote(note, api, 'flash', () => Promise.resolve(true), signal)).toEqual({
      jobId: 'j',
    });
    const body = network.mock.calls.at(-1)?.[1].body;
    expect(body).toContain('"maxCredits":7');
    expect(body).toContain('"startSec":10');
    expect(body).not.toContain('私人笔记');
    expect(body).not.toContain('signed');
  });
  it('cancels long videos before preparing material and rechecks after estimation', async () => {
    network.mockReset();
    const long = { ...note, mediaManifest: [{ ...note.mediaManifest![0]!, durationSec: 7201 }] };
    const accept = vi
      .fn<(msg: string, action: string) => Promise<boolean>>()
      .mockResolvedValueOnce(false);
    const signal = new AbortController().signal;
    await summarizeNote(long, api, 'flash', accept, signal);
    expect(network).not.toHaveBeenCalled();
    reply(asset);
    reply(quote);
    accept.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await summarizeNote(long, api, 'flash', accept, signal);
    expect(accept.mock.calls.map(([, action]) => action)).toEqual([
      '继续准备',
      '继续准备',
      '确认提交',
    ]);
    expect(network).toHaveBeenCalledTimes(2);
    expect(network.mock.calls.at(-1)?.[1].body).toContain('"longConfirmed":true');
  });
  it('requires consent to restore a missing summary at no new cost', async () => {
    network.mockReset();
    reply(asset);
    reply({ ...quote, credits: 0 });
    const confirm = vi.fn().mockResolvedValue(false);
    await summarizeNote(note, api, 'pro', confirm, new AbortController().signal);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('不再调用模型'), '确认提交');
    expect(network).toHaveBeenCalledTimes(2);
  });
  it('does not pay on stale screens, duplicate results or unreferenced images', async () => {
    network.mockReset();
    const controller = new AbortController();
    const go = () => Promise.resolve(true);
    await expect(
      summarizeNote({ ...note, assetHashes: [] }, api, 'pro', go, controller.signal),
    ).rejects.toThrow('关键帧');
    expect(network).not.toHaveBeenCalled();
    reply(asset);
    reply({ ...quote, completedDocId: 'prior' });
    expect(await summarizeNote(note, api, 'pro', go, controller.signal)).toEqual({
      docId: 'prior',
      reused: true,
    });
    reply(asset);
    reply(quote);
    await expect(
      summarizeNote(
        note,
        api,
        'pro',
        () => {
          controller.abort();
          return go();
        },
        controller.signal,
      ),
    ).rejects.toThrow();
    expect(network).toHaveBeenCalledTimes(4);
  });
});
