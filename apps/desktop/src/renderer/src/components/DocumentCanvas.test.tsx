import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DesktopDocDto } from '../../../shared/ipc.js';
import { DocumentCanvas } from './DocumentCanvas.js';

function createDoc(contentMd: string): DesktopDocDto {
  return {
    id: 'doc-1',
    kind: 'article_clip',
    title: 'Test Document',
    contentMd,
    tags: [],
    sourceUrl: 'https://example.com/article',
    author: 'Tester',
    publishedAt: null,
    clipRule: 'generic',
    wordCount: 42,
    assetHashes: [],
    syncPolicy: 'inherit',
    syncStatus: 'local',
    baseVersion: 0,
    conflictOf: null,
    createdAt: '2026-12-14T00:00:00.000Z',
    updatedAt: '2026-12-14T00:00:00.000Z',
    deletedAt: null,
  };
}

describe('DocumentCanvas', () => {
  it('renders blob:// images as clipopo-blob://blob/<hash>, sets no-referrer on external images, and strips unsafe schemes', () => {
    const hash = 'a'.repeat(64);
    const md = [
      `![local](blob://${hash})`,
      '',
      '![ext](https://pic.example.com/a.png)',
      '',
      '![bad](javascript:alert(1))',
      '',
      '[safe](https://example.com) and [xss](javascript:alert(1))',
    ].join('\n');

    const html = renderToStaticMarkup(
      <DocumentCanvas
        doc={createDoc(md)}
        settings={null}
        wideMode={false}
        editMode={false}
        onSaveEdit={vi.fn()}
        onCancelEdit={vi.fn()}
        onUpdateTags={vi.fn()}
        onOpenCapture={vi.fn()}
      />,
    );

    expect(html).toContain(`<img src="clipopo-blob://blob/${hash}" alt="local" loading="lazy"/>`);
    expect(html).toContain(
      '<img src="https://pic.example.com/a.png" alt="ext" loading="lazy" referrerPolicy="no-referrer"/>',
    );
    expect(html).toContain('<a href="https://example.com">safe</a>');
    expect(html).not.toContain('javascript:');
  });
});
