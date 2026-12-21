import { describe, expect, it } from 'vitest';
import { buildClipTaskDisplayTitle, extractHttpUrlsFromBatchInput } from './clip-urls.js';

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

  it('builds concise readable display titles from URLs', () => {
    expect(buildClipTaskDisplayTitle('https://www.zhihu.com/question/123/')).toBe(
      'zhihu.com/question/123',
    );
    const longUrl = `https://example.com/${'a'.repeat(80)}`;
    expect(buildClipTaskDisplayTitle(longUrl).length).toBeLessThanOrEqual(48);
  });
});
