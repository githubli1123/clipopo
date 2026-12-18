import { MarkdownManager } from '@tiptap/markdown';
import { getSchema } from '@tiptap/react';
import { describe, expect, it } from 'vitest';
import { CLIPOPO_MARKED_OPTIONS, createEditorExtensions } from './extensions.js';
import { shouldParsePastedMarkdown } from './markdown-paste.js';
import { parseSafeMarkdownDoc } from './sanitize-doc-json.js';

const SAMPLE_ARCHITECTURE_MD = [
  '# clipopo 架构与数据结构全景',
  '',
  '## 1. 包结构与依赖边界（分层拓扑）',
  '',
  '核心原则：**依赖只能向下，`shared` 是零依赖地基，`core` 不碰平台 API，引擎包不进 renderer**。',
  '',
  '```mermaid',
  'flowchart TD',
  '    subgraph foundation["地基层（零平台依赖）"]',
  '        SHARED["@clipopo/shared\\nzod 契约 / ResultEnvelope"]',
  '    end',
  '    SPECS --> SHARED',
  '```',
  '',
  '| 层 | 类型 | 位置 |',
  '| --- | --- | --- |',
  '| 桌面本地 | `LocalDocument` | SQLite |',
  '',
  '```mermaid',
  'erDiagram',
  '    LocalDocument ||--o{ MediaAsset : "mediaManifest[]"',
  '```',
].join('\n');

describe('shouldParsePastedMarkdown', () => {
  it('detects Markdown documents with headings, inline code inside bold, Mermaid fences, and tables', () => {
    expect(shouldParsePastedMarkdown(SAMPLE_ARCHITECTURE_MD, '')).toBe(true);
    expect(
      shouldParsePastedMarkdown(
        SAMPLE_ARCHITECTURE_MD,
        '<h1>clipopo</h1><svg><foreignObject><div><p>应用层</p></div></foreignObject></svg>',
      ),
    ).toBe(true);
  });

  it('rejects ordinary plain text and rich webpage HTML without Markdown syntax', () => {
    expect(shouldParsePastedMarkdown('Hello world', '')).toBe(false);
    expect(shouldParsePastedMarkdown('clipopo', '')).toBe(false);
    expect(shouldParsePastedMarkdown('https://example.com', '')).toBe(false);
    expect(
      shouldParsePastedMarkdown('Title\nNormal sentence', '<h2>Title</h2><p>Normal sentence</p>'),
    ).toBe(false);
  });

  it('detects inline Markdown without rich HTML wrapper', () => {
    expect(shouldParsePastedMarkdown('**bold** and $E=mc^2$', '')).toBe(true);
  });
});

describe('architecture Markdown paste round-trip', () => {
  it('parses Mermaid fences, GFM tables, and bold+code cleanly without backslash escaping', () => {
    const extensions = createEditorExtensions({ headless: true });
    const schema = getSchema(extensions);
    const manager = new MarkdownManager({
      extensions,
      markedOptions: CLIPOPO_MARKED_OPTIONS,
    });

    const sanitized = parseSafeMarkdownDoc(SAMPLE_ARCHITECTURE_MD, extensions);
    const doc = schema.nodeFromJSON(sanitized);
    doc.check();

    const codeBlocks = (sanitized.content ?? []).filter((node) => node.type === 'codeBlock');
    expect(codeBlocks.length).toBe(2);
    expect(codeBlocks.every((node) => node.attrs?.['language'] === 'mermaid')).toBe(true);

    const outMd = manager.serialize(sanitized);
    expect(outMd).toContain('```mermaid\nflowchart TD');
    expect(outMd).toContain('```mermaid\nerDiagram');
    expect(outMd).not.toContain('\\`\\`\\`mermaid');
    expect(outMd).not.toContain('\\[');
  });
});
