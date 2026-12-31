import { describe, expect, it } from 'vitest';
import {
  BLOB_CHECK_MAX_HASHES,
  BlobCheckRequestSchema,
  CAPTURE_DOM_ATTRS,
  CaptureMediaHintSchema,
  CaptureMetaHintsSchema,
  CleanRequestSchema,
  CleanResultSchema,
  CloudDocumentSchema,
  LoginRequestSchema,
  MediaAssetSchema,
  RegisterRequestSchema,
  SYNC_PUSH_MAX_DOCS,
  SyncPushRequestSchema,
  SyncPushResponseSchema,
  extractHttpUrlFromInput,
} from './index.js';

describe('@clipopo/shared contracts', () => {
  it('validates auth register and login payloads', () => {
    const reg = RegisterRequestSchema.parse({
      email: 'user@example.com',
      password: 'password123',
      deviceName: 'My Laptop',
      platform: 'desktop_win',
    });
    expect(reg.email).toBe('user@example.com');
    expect(reg.inviteCode).toBeUndefined();

    const regWithInvite = RegisterRequestSchema.parse({
      email: 'user2@example.com',
      password: 'password123',
      deviceName: 'My Laptop',
      platform: 'desktop_win',
      inviteCode: 'vip-2026',
    });
    expect(regWithInvite.inviteCode).toBe('vip-2026');

    expect(() =>
      RegisterRequestSchema.parse({
        email: 'not-an-email',
        password: 'short',
        deviceName: 'PC',
        platform: 'desktop_win',
      }),
    ).toThrow();

    const login = LoginRequestSchema.parse({
      email: 'user@example.com',
      password: 'password123',
      deviceName: 'Work PC',
      platform: 'desktop_mac',
    });
    expect(login.deviceId).toBeUndefined();
  });

  it('preserves media loss diagnostics on successful and empty extractions', () => {
    const diagnostics = {
      strategy: 'generic',
      mediaReconciliation: {
        candidateCount: 2,
        missing: [
          {
            slotId: 's1',
            kind: 'embed',
            sourceUrl: 'https://player.vimeo.com/video/123',
            title: 'Demo',
          },
          { slotId: 's2', kind: 'video' },
        ],
      },
    };
    for (const result of [
      {
        status: 'ok',
        markdown: 'Content',
        doc: { title: 'Test' },
        media: [],
        rule: 'defuddle',
        wordCount: 7,
      },
      { status: 'no_rule', domain: 'blog.example.org', message: 'Empty source' },
    ]) {
      expect(CleanResultSchema.parse({ ...result, diagnostics })).toEqual({
        ...result,
        diagnostics,
      });
      expect(
        CleanResultSchema.safeParse({
          ...result,
          diagnostics: {
            strategy: 'generic',
            mediaReconciliation: { candidateCount: 1, missing: [{ slotId: 'm1', kind: 'image' }] },
          },
        }).success,
      ).toBe(false);
    }
  });

  it('validates clean request and discriminated clean result', () => {
    const req = CleanRequestSchema.parse({
      url: 'https://zhuanlan.zhihu.com/p/12345',
      html: '<html><body><p>Hello</p></body></html>',
    });
    expect(req.url).toContain('zhihu.com');

    expect(() =>
      CleanRequestSchema.parse({
        url: 'javascript:alert(1)',
        html: '<p>x</p>',
      }),
    ).toThrow();

    const res = CleanResultSchema.parse({
      status: 'ok',
      markdown: '# Title',
      doc: { title: 'Title' },
      media: [
        {
          id: 'm1',
          kind: 'image',
          sourceUrl: 'https://img.example.com/a.png',
          alt: 'pic',
          status: 'pending',
        },
      ],
      rule: 'zhihu',
      wordCount: 5,
    });
    expect(res.status).toBe('ok');

    const richReq = CleanRequestSchema.parse({
      url: 'https://blog.example.com/p/1',
      html: '<html><body><p>Hello</p></body></html>',
      captureProfile: 'desktop',
      metaHints: {
        title: 'Blog Post',
        canonicalUrl: 'https://blog.example.com/p/1',
        language: 'en',
      },
      mediaHints: [
        {
          kind: 'video',
          url: 'https://cdn.example.com/demo.mp4',
          posterUrl: 'https://cdn.example.com/poster.jpg',
          width: 1280,
          height: 720,
          mimeType: 'video/mp4',
        },
      ],
    });
    expect(richReq.captureProfile).toBe('desktop');
    expect(richReq.mediaHints).toHaveLength(1);
    expect(CAPTURE_DOM_ATTRS.hidden).toBe('data-clipopo-hidden');

    const richRes = CleanResultSchema.parse({
      status: 'ok',
      markdown: '# Title\n\n![Demo](media://m1)',
      doc: { title: 'Title' },
      media: [
        {
          id: 'm1',
          kind: 'video',
          sourceUrl: 'https://cdn.example.com/demo.mp4',
          posterUrl: 'https://cdn.example.com/poster.jpg',
          blobHash: null,
          status: 'remote_only',
        },
      ],
      rule: 'defuddle',
      wordCount: 12,
      diagnostics: { strategy: 'generic', fallbackFrom: 'broken_rule' },
    });
    expect(richRes.status).toBe('ok');
    if (richRes.status === 'ok') {
      expect(richRes.media).toHaveLength(1);
      expect(richRes.diagnostics?.fallbackFrom).toBe('broken_rule');
    }

    expect(() =>
      MediaAssetSchema.parse({
        id: 'm1',
        kind: 'image',
        sourceUrl: 'https://img.example.com/a.png',
        blobHash: 'not-sha256',
        status: 'local',
      }),
    ).toThrow();
  });

  it('validates sync push request defaults and rejects invalid hashes', () => {
    const hash = 'a'.repeat(64);
    const push = SyncPushRequestSchema.parse({
      deviceId: 'dev-1',
      docs: [
        {
          id: 'doc-1',
          kind: 'article_clip',
          title: 'Article',
          contentMd: 'Body',
          tags: ['tech'],
          wordCount: 4,
          assetHashes: [hash],
          baseVersion: 0,
        },
      ],
    });
    expect(push.docs[0]?.deleted).toBe(false);
    expect(push.docs[0]?.mediaManifest).toBeUndefined();

    const posterHash = 'b'.repeat(64);
    const pushWithMedia = SyncPushRequestSchema.parse({
      docs: [
        {
          id: 'doc-2',
          kind: 'article_clip',
          title: 'Media Article',
          contentMd: '![Demo](media://m1)',
          tags: [],
          wordCount: 5,
          assetHashes: [posterHash],
          mediaManifest: [
            {
              id: 'm1',
              kind: 'video',
              sourceUrl: 'https://cdn.example.com/demo.mp4',
              posterUrl: 'https://cdn.example.com/poster.jpg',
              posterBlobHash: posterHash,
              blobHash: null,
              status: 'remote_only',
            },
          ],
          baseVersion: 0,
        },
      ],
    });
    expect(pushWithMedia.docs[0]?.mediaManifest).toHaveLength(1);

    const cloudWithMedia = CloudDocumentSchema.parse({
      id: 'doc-2',
      userId: 'u1',
      kind: 'article_clip',
      title: 'Media Article',
      contentMd: '![Demo](media://m1)',
      tags: [],
      sourceUrl: 'https://example.com',
      author: null,
      publishedAt: null,
      clipRule: 'defuddle',
      wordCount: 5,
      assetHashes: [posterHash],
      mediaManifest: pushWithMedia.docs[0]?.mediaManifest,
      version: 1,
      syncSeq: 1,
      createdAt: '2026-12-15T00:00:00.000Z',
      updatedAt: '2026-12-15T00:00:00.000Z',
      deletedAt: null,
    });
    expect(cloudWithMedia.mediaManifest?.[0]?.posterBlobHash).toBe(posterHash);

    expect(() =>
      SyncPushRequestSchema.parse({
        deviceId: 'dev-1',
        docs: [
          {
            id: 'doc-1',
            kind: 'note',
            title: 'Note',
            contentMd: 'Body',
            tags: [],
            wordCount: 4,
            assetHashes: ['not-a-sha256'],
            baseVersion: 0,
          },
        ],
      }),
    ).toThrow();
  });

  it('rejects obsolete local-only requests even if the docs array is present', () => {
    const revokes = [{ id: 'doc-1', baseVersion: 1 }];
    expect(SyncPushRequestSchema.safeParse({ revokes }).success).toBe(false);
    expect(SyncPushRequestSchema.safeParse({ docs: [], revokes }).success).toBe(false);
  });

  it('enforces shared batch limits, optional deviceId/clientMutationId, and rejected response field', () => {
    expect(SYNC_PUSH_MAX_DOCS).toBe(100);
    expect(BLOB_CHECK_MAX_HASHES).toBe(200);

    const parsedReq = SyncPushRequestSchema.parse({
      docs: [
        {
          id: 'doc-1',
          kind: 'note',
          title: 'Note',
          contentMd: 'Body',
          tags: [],
          wordCount: 4,
          assetHashes: [],
          baseVersion: 0,
          clientMutationId: 'dev-1:doc-1:1',
        },
      ],
    });
    expect(parsedReq.deviceId).toBeUndefined();
    expect(parsedReq.docs[0]?.clientMutationId).toBe('dev-1:doc-1:1');

    const tooManyHashes = Array.from({ length: BLOB_CHECK_MAX_HASHES + 1 }, () => 'a'.repeat(64));
    expect(() => BlobCheckRequestSchema.parse({ hashes: tooManyHashes })).toThrow();

    expect(() => SyncPushResponseSchema.parse({ synced: [], conflicts: [] })).toThrow();

    const withRejected = SyncPushResponseSchema.parse({
      synced: [],
      conflicts: [],
      rejected: [{ id: 'doc-x', reason: 'INVALID_BASE_VERSION', message: 'missing doc' }],
    });
    expect(withRejected.rejected).toHaveLength(1);
  });

  it('extracts http/https URLs from share text while preserving query tokens and rejecting unsafe schemes', () => {
    expect(extractHttpUrlFromInput('https://mp.weixin.qq.com/s/NabEwFkOxHhRyYOk0ZgkSg')).toBe(
      'https://mp.weixin.qq.com/s/NabEwFkOxHhRyYOk0ZgkSg',
    );
    expect(
      extractHttpUrlFromInput(
        '73 甜宝发布了一篇小红书笔记，快来看吧！😆 https://xhslink.com/o/6q8Lri9pGMr 复制本条信息，打开【小红书】App查看！',
      ),
    ).toBe('https://xhslink.com/o/6q8Lri9pGMr');
    expect(
      extractHttpUrlFromInput(
        '【推荐文章】打开（https://www.xiaohongshu.com/explore/6b2008b1?xsec_token=CB5ABw%3D&xsec_source=app_share），查看完整图集！',
      ),
    ).toBe(
      'https://www.xiaohongshu.com/explore/6b2008b1?xsec_token=CB5ABw%3D&xsec_source=app_share',
    );
    expect(extractHttpUrlFromInput('See (https://en.wikipedia.org/wiki/Foo_(bar)).')).toBe(
      'https://en.wikipedia.org/wiki/Foo_(bar)',
    );
    expect(extractHttpUrlFromInput('javascript:alert(1)')).toBeNull();
    expect(extractHttpUrlFromInput('file:///C:/secret.txt')).toBeNull();
    expect(extractHttpUrlFromInput('   ')).toBeNull();
    expect(extractHttpUrlFromInput('这里没有任何链接')).toBeNull();
  });

  it('validates extended CaptureMetaHintsSchema and live_photo motionUrl fields', () => {
    const meta = CaptureMetaHintsSchema.parse({
      title: '18张实况图',
      author: '甜宝',
      published: '2026-12-15',
      description: '正文第一行\n正文第二行',
    });
    expect(meta.author).toBe('甜宝');

    const hint = CaptureMediaHintSchema.parse({
      kind: 'live_photo',
      url: 'https://sns-webpic-qc.xhscdn.com/photo.jpg',
      posterUrl: 'https://sns-webpic-qc.xhscdn.com/photo.jpg',
      motionUrl: 'https://sns-video-bd.xhscdn.com/motion.mp4',
      provider: 'xiaohongshu',
    });
    expect(hint.motionUrl).toBe('https://sns-video-bd.xhscdn.com/motion.mp4');

    const asset = MediaAssetSchema.parse({
      id: 'm1',
      kind: 'live_photo',
      sourceUrl: 'https://sns-webpic-qc.xhscdn.com/photo.jpg',
      motionUrl: 'https://sns-video-bd.xhscdn.com/motion.mp4',
      status: 'pending',
    });
    expect(asset.motionUrl).toBe('https://sns-video-bd.xhscdn.com/motion.mp4');
  });
});
