import { describe, expect, it } from 'vitest';
import { buildClipTaskDisplayTitle } from './clip-urls.js';

describe('clip-urls', () => {
  it('builds concise readable display titles from URLs', () => {
    expect(buildClipTaskDisplayTitle('https://www.zhihu.com/question/123/')).toBe(
      'zhihu.com/question/123',
    );
    const longUrl = `https://example.com/${'a'.repeat(80)}`;
    expect(buildClipTaskDisplayTitle(longUrl).length).toBeLessThanOrEqual(48);
  });
});
