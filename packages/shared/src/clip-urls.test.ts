import { describe, expect, it } from 'vitest';
import { extractHttpUrlsFromBatchInput } from './index.js';

describe('clip-urls', () => {
  it('extracts single URL, share copy, and multi-line batch URLs with deduplication', () => {
    expect(extractHttpUrlsFromBatchInput('https://mp.weixin.qq.com/s/abc')).toEqual([
      'https://mp.weixin.qq.com/s/abc',
    ]);

    expect(
      extractHttpUrlsFromBatchInput(
        '小红书分享：超棒的架构笔记 http://xhslink.com/o/12345，快来看！',
      ),
    ).toEqual(['http://xhslink.com/o/12345']);

    expect(
      extractHttpUrlsFromBatchInput(
        [
          '第一篇 https://example.com/a',
          '第二篇 https://example.com/b）',
          '重复 https://example.com/a',
          '第三篇 https://zhuanlan.zhihu.com/p/999',
        ].join('\n'),
      ),
    ).toEqual([
      'https://example.com/a',
      'https://example.com/b',
      'https://zhuanlan.zhihu.com/p/999',
    ]);

    expect(extractHttpUrlsFromBatchInput('not a url at all')).toEqual([]);
  });

  it('keeps the first distinct links in share order up to the requested limit', () => {
    expect(
      extractHttpUrlsFromBatchInput(
        'https://example.com/a https://example.com/a https://example.com/b https://example.com/c',
        2,
      ),
    ).toEqual(['https://example.com/a', 'https://example.com/b']);
  });
});
