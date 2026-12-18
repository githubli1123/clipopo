import { describe, expect, it } from 'vitest';
import {
  buildImageRequestSrc,
  domainLabelFromUrl,
  isExternalImageSrc,
  isLocalBlobImageSrc,
  isSafeEditorLinkUrl,
  normalizeMediaSrc,
  parseMediaRefId,
  resolveBlobImageSrc,
} from './markdown.js';
import { extractHeadingsFromMarkdown } from '../markdown-codec/index.js';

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

  it('normalizes media srcs: keeps blob/media/http/data, drops dangerous schemes', () => {
    const hash = 'b'.repeat(64);
    expect(normalizeMediaSrc(`blob://${hash}`)).toBe(`blob://${hash}`);
    expect(normalizeMediaSrc('  media://m1  ')).toBe('media://m1');
    expect(normalizeMediaSrc('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(normalizeMediaSrc('javascript:alert(1)')).toBeNull();
    expect(normalizeMediaSrc('file:///etc/passwd')).toBeNull();
    expect(normalizeMediaSrc('')).toBeNull();
    expect(parseMediaRefId('media://m1')).toBe('m1');
    expect(parseMediaRefId('media://../bad')).toBeNull();
    expect(isSafeEditorLinkUrl('https://example.com/doc')).toBe(true);
    expect(isSafeEditorLinkUrl('#section-1')).toBe(true);
    expect(isSafeEditorLinkUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeEditorLinkUrl(`blob://${hash}`)).toBe(false);
  });

  it('extracts headings while ignoring fenced code blocks', () => {
    const md = [
      '# Title',
      '```bash',
      '# Not a heading',
      '```',
      '## Section One',
      '### Detail',
      '#### Too deep (excluded)',
    ].join('\n');

    expect(extractHeadingsFromMarkdown(md)).toEqual([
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
