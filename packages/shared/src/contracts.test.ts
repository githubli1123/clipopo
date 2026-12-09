import { describe, expect, it } from 'vitest';
import {
  CleanRequestSchema,
  CleanResultSchema,
  LoginRequestSchema,
  RegisterRequestSchema,
  SyncPushRequestSchema,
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
      usedImages: [{ url: 'https://img.example.com/a.png', alt: 'pic' }],
      rule: 'zhihu.json',
      wordCount: 5,
    });
    expect(res.status).toBe('ok');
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
    expect(push.revokes).toEqual([]);
    expect(push.docs[0]?.deleted).toBe(false);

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
});
