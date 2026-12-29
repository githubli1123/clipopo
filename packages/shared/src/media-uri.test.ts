import { describe, expect, it } from 'vitest';
import {
  MAX_CLOUD_BLOB_BYTES,
  collectDocumentAssetHashes,
  extractBlobHashesFromMarkdown,
  extractBlobHashesFromMediaManifest,
  formatBlobUri,
  formatClipopoBlobUri,
  parseBlobUriHash,
  parseMediaRefId,
  replaceMarkdownMediaRefs,
  rewriteImageUrls,
} from './index.js';

describe('@clipopo/shared media-uri helpers', () => {
  it('rewrites only mapped images for archival and export, leaving rich media intact', () => {
    const md = '![图](https://example.com/p%281%29.png) ![视频](media://m2)';
    const archived = rewriteImageUrls(
      md,
      new Map([['https://example.com/p(1).png', 'blob://image']]),
    );
    expect(archived).toBe('![图](blob://image) ![视频](media://m2)');
    expect(rewriteImageUrls(archived, new Map([['blob://image', 'assets/p.png']]))).toBe(
      '![图](assets/p.png) ![视频](media://m2)',
    );
  });

  it('exposes shared 25MB cloud blob limit and formats/parses blob URIs', () => {
    expect(MAX_CLOUD_BLOB_BYTES).toBe(25 * 1024 * 1024);

    const upperHash = 'A'.repeat(64);
    const lowerHash = 'a'.repeat(64);

    expect(formatBlobUri(upperHash)).toBe(`blob://${lowerHash}`);
    expect(formatClipopoBlobUri(upperHash)).toBe(`clipopo-blob://blob/${lowerHash}`);
    expect(parseBlobUriHash(`blob://${upperHash}`)).toBe(lowerHash);
    expect(parseBlobUriHash(`clipopo-blob://blob/${upperHash}`)).toBe(lowerHash);
    expect(parseBlobUriHash(`clipopo-blob://${upperHash}/`)).toBe(lowerHash);
    expect(parseBlobUriHash('https://example.com/a.png')).toBeNull();
    expect(parseBlobUriHash('blob://short')).toBeNull();
  });

  it('parses and replaces media:// references cleanly', () => {
    expect(parseMediaRefId('media://m1')).toBe('m1');
    expect(parseMediaRefId('media://asset_2-a')).toBe('asset_2-a');
    expect(parseMediaRefId('media://../bad')).toBeNull();
    expect(parseMediaRefId('blob://abc')).toBeNull();

    const replaced = replaceMarkdownMediaRefs(
      'Text ![A](media://m1) and ![B](media://m2)',
      (id, alt) => (id === 'm1' ? `![${alt}](assets/m1.mp4)` : null),
    );
    expect(replaced).toBe('Text ![A](assets/m1.mp4) and ![B](media://m2)');
  });

  it('extracts and merges deduplicated asset hashes from markdown and mediaManifest', () => {
    const h1 = '1'.repeat(64);
    const h2 = '2'.repeat(64);
    const h3 = '3'.repeat(64);
    const h4 = '4'.repeat(64);

    const md = `![a](blob://${h1}) ![b](clipopo-blob://blob/${h2.toUpperCase()})`;
    expect(extractBlobHashesFromMarkdown(md)).toEqual([h1, h2]);

    const manifest = [
      {
        id: 'm1',
        kind: 'live_photo' as const,
        sourceUrl: 'https://example.com/p.jpg',
        blobHash: h2,
        posterBlobHash: h2,
        motionBlobHash: h3,
        status: 'local' as const,
      },
    ];
    expect(extractBlobHashesFromMediaManifest(manifest)).toEqual([h2, h3]);
    expect(collectDocumentAssetHashes([h4.toUpperCase()], md, manifest)).toEqual([h4, h1, h2, h3]);
  });
});
