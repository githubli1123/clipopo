import { describe, expect, it } from 'vitest';
import {
  buildImageRequestSrc,
  domainLabelFromUrl,
  extractMarkdownHeadings,
  isExternalImageSrc,
  isLocalBlobImageSrc,
  parseMediaRefId,
  resolveBlobImageSrc,
  transformMarkdownUrl,
} from './markdown.js';

describe('renderer markdown utils', () => {
  it('rewrites blob:// sha256 URLs to clipopo-blob://blob/ and rejects unsafe schemes', () => {
    const hash = 'A'.repeat(64);
    const lowerHash = 'a'.repeat(64);
    expect(resolveBlobImageSrc(`blob://${hash}`)).toBe(`clipopo-blob://blob/${lowerHash}`);
    expect(resolveBlobImageSrc(`clipopo-blob://${hash}`)).toBe(`clipopo-blob://blob/${lowerHash}`);
    expect(resolveBlobImageSrc(`clipopo-blob://blob/${hash}`)).toBe(
      `clipopo-blob://blob/${lowerHash}`,
    );
    expect(resolveBlobImageSrc('https://example.com/a.png')).toBe('https://example.com/a.png');
    expect(resolveBlobImageSrc('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(resolveBlobImageSrc('javascript:alert(1)')).toBe('');
    expect(resolveBlobImageSrc('file:///etc/passwd')).toBe('');

    expect(isExternalImageSrc('https://example.com/a.png')).toBe(true);
    expect(isExternalImageSrc(`clipopo-blob://blob/${lowerHash}`)).toBe(false);
    expect(isLocalBlobImageSrc(`clipopo-blob://blob/${lowerHash}`)).toBe(true);
    expect(isLocalBlobImageSrc('https://example.com/a.png')).toBe(false);
    expect(buildImageRequestSrc(`clipopo-blob://blob/${lowerHash}`, 0)).toBe(
      `clipopo-blob://blob/${lowerHash}`,
    );
    expect(buildImageRequestSrc(`clipopo-blob://blob/${lowerHash}`, 2)).toBe(
      `clipopo-blob://blob/${lowerHash}?retry=2`,
    );
    expect(buildImageRequestSrc('https://example.com/a.png', 2)).toBe('https://example.com/a.png');
  });

  it('allows blob/data/http URLs on img src while sanitizing links', () => {
    const hash = 'b'.repeat(64);
    expect(transformMarkdownUrl(`blob://${hash}`, 'src', { tagName: 'img' })).toBe(
      `clipopo-blob://blob/${hash}`,
    );
    expect(transformMarkdownUrl('data:image/png;base64,AAAA', 'src', { tagName: 'img' })).toBe(
      'data:image/png;base64,AAAA',
    );
    expect(transformMarkdownUrl('javascript:alert(1)', 'src', { tagName: 'img' })).toBe('');
    expect(parseMediaRefId('media://m1')).toBe('m1');
    expect(parseMediaRefId('media://../bad')).toBeNull();
    expect(transformMarkdownUrl('media://m2', 'src', { tagName: 'img' })).toBe('media://m2');

    expect(transformMarkdownUrl(`blob://${hash}`, 'href', { tagName: 'a' })).toBe('');
    expect(transformMarkdownUrl('javascript:alert(1)', 'href', { tagName: 'a' })).toBe('');
    expect(transformMarkdownUrl('https://example.com/doc', 'href', { tagName: 'a' })).toBe(
      'https://example.com/doc',
    );
    expect(transformMarkdownUrl('#section-1', 'href', { tagName: 'a' })).toBe('#section-1');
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
