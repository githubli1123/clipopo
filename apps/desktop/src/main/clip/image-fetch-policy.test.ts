import { describe, expect, it } from 'vitest';
import {
  buildImageFetchAttempts,
  CLIPOPO_NO_REFERER,
  CLIPOPO_REFERER_HEADER,
  rewriteClipRefererHeaders,
} from './image-fetch-policy.js';

describe('image-fetch-policy', () => {
  it('builds anti-hotlink fetch attempts when referer is a safe external URL', () => {
    expect(buildImageFetchAttempts('https://www.zhihu.com/question/1')).toEqual([
      { credentials: 'include', referer: 'https://www.zhihu.com/question/1' },
      { credentials: 'omit', referer: CLIPOPO_NO_REFERER },
      { credentials: 'omit', referer: 'https://www.zhihu.com/question/1' },
    ]);
  });

  it('ignores unsafe or missing referer URLs and falls back to no-referer attempts', () => {
    const expected = [
      { credentials: 'omit', referer: CLIPOPO_NO_REFERER },
      { credentials: 'include', referer: CLIPOPO_NO_REFERER },
    ];
    expect(buildImageFetchAttempts(undefined)).toEqual(expected);
    expect(buildImageFetchAttempts('http://127.0.0.1:8788/secret')).toEqual(expected);
    expect(buildImageFetchAttempts('file:///etc/passwd')).toEqual(expected);
  });

  it('rewrites request headers only when marker header is present', () => {
    const untouched = { Accept: 'text/html', Referer: 'https://keep.example.com/' };
    expect(rewriteClipRefererHeaders(untouched)).toBe(untouched);

    const injected = rewriteClipRefererHeaders({
      Accept: 'image/*',
      [CLIPOPO_REFERER_HEADER]: 'https://mp.weixin.qq.com/s/abc',
      referer: 'https://old.example.com/',
    });
    expect(injected).toEqual({
      Accept: 'image/*',
      Referer: 'https://mp.weixin.qq.com/s/abc',
    });

    const stripped = rewriteClipRefererHeaders({
      Accept: 'image/*',
      'X-Clipopo-Referer': CLIPOPO_NO_REFERER,
      Referer: 'https://old.example.com/',
    });
    expect(stripped).toEqual({
      Accept: 'image/*',
    });
  });
});
