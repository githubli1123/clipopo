import { describe, expect, it } from 'vitest';
import { domainLabelFromUrl, extractMarkdownHeadings, resolveBlobImageSrc } from './markdown.js';

describe('renderer markdown utils', () => {
  it('rewrites blob:// sha256 URLs to clipopo-blob:// and rejects unsafe schemes', () => {
    const hash = 'A'.repeat(64);
    expect(resolveBlobImageSrc(`blob://${hash}`)).toBe(`clipopo-blob://${'a'.repeat(64)}`);
    expect(resolveBlobImageSrc('https://example.com/a.png')).toBe('https://example.com/a.png');
    expect(resolveBlobImageSrc('javascript:alert(1)')).toBe('');
  });

  it('extracts headings while ignoring fenced code blocks', () => {
    const md = [
      '# Title',
      '```bash',
      '# Not a heading',
      '```',
      '## Section One',
      '### Detail',
    ].join('\n');

    expect(extractMarkdownHeadings(md)).toEqual([
      { id: 'heading-0', level: 1, text: 'Title' },
      { id: 'heading-1', level: 2, text: 'Section One' },
      { id: 'heading-2', level: 3, text: 'Detail' },
    ]);
  });

  it('maps domain badges cleanly', () => {
    expect(domainLabelFromUrl('https://zhuanlan.zhihu.com/p/1', 'article_clip')).toEqual({
      badge: '知',
      label: '知乎',
    });
    expect(domainLabelFromUrl('https://mp.weixin.qq.com/s/1', 'article_clip')).toEqual({
      badge: '微',
      label: '微信',
    });
    expect(domainLabelFromUrl(null, 'note')).toEqual({
      badge: '笔',
      label: '个人笔记',
    });
  });
});
