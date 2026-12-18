import { MarkdownManager } from '@tiptap/markdown';
import { type Schema } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import { getSchema, type AnyExtension, type JSONContent } from '@tiptap/react';
import { describe, expect, it } from 'vitest';
import { CLIPOPO_MARKED_OPTIONS, createEditorExtensions } from './extensions.js';
import { parseSafeMarkdownDoc, sanitizeProseMirrorDocJson } from './sanitize-doc-json.js';

function createRoundtripSuite(): {
  readonly extensions: AnyExtension[];
  readonly manager: MarkdownManager;
  readonly schema: Schema;
} {
  const extensions = createEditorExtensions({ headless: true });
  return {
    extensions,
    schema: getSchema(extensions),
    manager: new MarkdownManager({
      extensions,
      markedOptions: CLIPOPO_MARKED_OPTIONS,
    }),
  };
}

function assertValidProseMirrorDoc(json: JSONContent, schema: Schema): void {
  const doc = schema.nodeFromJSON(json);
  doc.check();
  expect(() => doc.contentMatchAt(0)).not.toThrow();
}

describe('Tiptap MarkdownManager roundtrip with ClipopoMediaNode', () => {
  it('preserves blob:// and media:// URLs verbatim across parse and serialize while rejecting unsafe schemes', () => {
    const { manager, schema } = createRoundtripSuite();
    const hash = 'a'.repeat(64);
    const inputMd = [
      '# Heading One',
      '',
      `![local](blob://${hash})`,
      '',
      '![实况图 1](media://m1)',
      '',
      '![ext](https://pic.example.com/a.png)',
      '',
      '![bad](javascript:alert(1))',
      '',
      '[safe](https://example.com)',
    ].join('\n');

    const json = sanitizeProseMirrorDocJson(manager.parse(inputMd), schema);
    assertValidProseMirrorDoc(json, schema);
    const outMd = manager.serialize(json);

    expect(outMd).toContain('# Heading One');
    expect(outMd).toContain(`![local](blob://${hash})`);
    expect(outMd).toContain('![实况图 1](media://m1)');
    expect(outMd).toContain('![ext](https://pic.example.com/a.png)');
    expect(outMd).toContain('[safe](https://example.com)');
    expect(outMd).not.toContain('clipopo-blob://');
    expect(outMd).not.toContain('javascript:');
  });

  it('round-trips GFM tables, task lists, fenced code blocks, and basic formatting', () => {
    const { manager, schema } = createRoundtripSuite();
    const inputMd = [
      '## Checklist & Table',
      '',
      'Text with **bold**, *italic*, ~~strike~~, and `inline`.',
      '',
      '> A blockquote line',
      '',
      '- [ ] Open task',
      '- [x] Done task',
      '',
      '| Name | Role |',
      '| --- | --- |',
      '| Alice | Admin |',
      '',
      '```typescript',
      'const x = 1;',
      '```',
    ].join('\n');

    const json = manager.parse(inputMd);
    assertValidProseMirrorDoc(json, schema);
    const outMd = manager.serialize(json);
    const reparsed = manager.parse(outMd);
    assertValidProseMirrorDoc(reparsed, schema);

    expect(outMd).toContain('## Checklist');
    expect(reparsed.content?.[0]?.content?.[0]?.text).toBe('Checklist & Table');
    expect(outMd).toContain('**bold**');
    expect(outMd).toContain('*italic*');
    expect(outMd).toContain('~~strike~~');
    expect(outMd).toContain('`inline`');
    expect(outMd).toContain('> A blockquote line');
    expect(outMd).toContain('- [ ] Open task');
    expect(outMd).toContain('- [x] Done task');
    expect(outMd).toMatch(/\|\s*Name\s*\|\s*Role\s*\|/);
    expect(outMd).toMatch(/\|\s*Alice\s*\|\s*Admin\s*\|/);
    expect(outMd).toContain('```typescript');
    expect(outMd).toContain('const x = 1;');
  });

  it('round-trips KaTeX inline and block math while leaving currency text untouched', () => {
    const { manager, schema } = createRoundtripSuite();
    const inputMd = [
      '置换矩阵具有特殊性质 $\\mathbf{\\mathit{P}}^{- 1} = \\mathbf{\\mathit{P}}^{T}$ 即 $\\mathbf{\\mathit{P}}^{T} \\mathbf{\\mathit{P}} = \\mathbf{\\mathit{I}}$ 。',
      '',
      'Price is $100 and $200 in USD.',
      '',
      '$$',
      '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
      '$$',
    ].join('\n');

    const json = manager.parse(inputMd);
    assertValidProseMirrorDoc(json, schema);
    const firstParagraphNodes = json.content?.[0]?.content ?? [];
    expect(firstParagraphNodes.some((n) => n.type === 'inlineMath')).toBe(true);

    const priceParagraphNodes = json.content?.[1]?.content ?? [];
    expect(priceParagraphNodes.some((n) => n.type === 'inlineMath')).toBe(false);

    expect(json.content?.some((n) => n.type === 'blockMath')).toBe(true);

    const outMd = manager.serialize(json);
    expect(outMd).toContain('$\\mathbf{\\mathit{P}}^{- 1} = \\mathbf{\\mathit{P}}^{T}$');
    expect(outMd).toContain(
      '$\\mathbf{\\mathit{P}}^{T} \\mathbf{\\mathit{P}} = \\mathbf{\\mathit{I}}$',
    );
    expect(outMd).toContain('Price is $100 and $200 in USD.');
    expect(outMd).toContain('$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$');
  });

  it('round-trips Mermaid code blocks, Obsidian/GitHub Callouts, Highlight, Subscript, and Superscript', () => {
    const { manager, schema } = createRoundtripSuite();
    const inputMd = [
      '> [!NOTE] 重要提示',
      '> 这里包含 **加粗** 与行内公式 $E = mc^2$。',
      '>',
      '> 第二段正文内容。',
      '',
      '> [!WARNING]',
      '> 默认标题警告内容。',
      '',
      '> 普通引用块保持不变',
      '',
      '水分子 H<sub>2</sub>O 与质能方程 E = mc<sup>2</sup> 以及 ==高亮文本== 。',
      '',
      '```mermaid',
      'flowchart LR',
      '  A[Clip] --> B[Clean]',
      '```',
    ].join('\n');

    const json = manager.parse(inputMd);
    assertValidProseMirrorDoc(json, schema);
    expect(json.content?.[0]?.type).toBe('callout');
    expect(json.content?.[0]?.attrs?.['calloutType']).toBe('note');
    expect(json.content?.[0]?.attrs?.['title']).toBe('重要提示');
    expect(json.content?.[1]?.type).toBe('callout');
    expect(json.content?.[1]?.attrs?.['calloutType']).toBe('warning');
    expect(json.content?.[2]?.type).toBe('blockquote');

    const outMd = manager.serialize(json);
    expect(outMd).toContain('> [!NOTE] 重要提示');
    expect(outMd).toContain('> 这里包含 **加粗** 与行内公式 $E = mc^2$。');
    expect(outMd).toContain('> [!WARNING]\n> 默认标题警告内容。');
    expect(outMd).toContain('> 普通引用块保持不变');
    expect(outMd).toContain('H<sub>2</sub>O');
    expect(outMd).toContain('mc<sup>2</sup>');
    expect(outMd).toContain('==高亮文本==');
    expect(outMd).toContain('```mermaid\nflowchart LR\n  A[Clip] --> B[Clean]\n```');
  });

  it('never emits raw media:// or blob:// img tags in renderHTML (toDOM)', () => {
    const schema = getSchema(createEditorExtensions({ headless: true }));
    const imageType = schema.nodes['image'];
    expect(imageType).toBeDefined();
    if (!imageType || !imageType.spec.toDOM) {
      return;
    }

    const mediaSpec = imageType.spec.toDOM(
      imageType.create({ src: 'media://m1', alt: '实况图 1' }),
    );
    expect(Array.isArray(mediaSpec)).toBe(true);
    if (Array.isArray(mediaSpec)) {
      expect(mediaSpec[0]).toBe('span');
      expect((mediaSpec[1] as Record<string, unknown>)['data-clipopo-media-src']).toBe(
        'media://m1',
      );
    }

    const hash = 'a'.repeat(64);
    const blobSpec = imageType.spec.toDOM(imageType.create({ src: `blob://${hash}`, alt: '图' }));
    expect(Array.isArray(blobSpec)).toBe(true);
    if (Array.isArray(blobSpec)) {
      expect(blobSpec[0]).toBe('img');
      expect((blobSpec[1] as Record<string, unknown>)['src']).toBe(`clipopo-blob://blob/${hash}`);
      expect((blobSpec[1] as Record<string, unknown>)['data-clipopo-media-src']).toBe(
        `blob://${hash}`,
      );
    }
  });

  it('keeps standalone images wrapped inside paragraphs so ProseMirror contentMatchAt never crashes', () => {
    const { manager, schema } = createRoundtripSuite();
    const inputMd = [
      '![实况图 1](media://m1)',
      '',
      '![实况图 2](media://m2)',
      '',
      '- item',
      '',
      '  ![列表图](media://m3)',
      '',
      '前缀 ![行内图](media://m4) 后缀',
    ].join('\n');

    const parsed = manager.parse(inputMd);
    assertValidProseMirrorDoc(parsed, schema);
    expect(parsed.content?.[0]?.type).toBe('paragraph');
    expect(parsed.content?.[0]?.content?.[0]?.type).toBe('image');

    const outMd = manager.serialize(parsed);
    expect(outMd).toContain('![实况图 1](media://m1)');
    expect(outMd).toContain('![实况图 2](media://m2)');
    expect(outMd).toContain('![列表图](media://m3)');
    expect(outMd).toContain('前缀 ![行内图](media://m4) 后缀');
  });

  it('sanitizes adversarial and malformed Markdown inputs into valid ProseMirror EditorState trees', () => {
    const { extensions, schema } = createRoundtripSuite();
    const adversarialInputs = [
      '',
      '   ',
      '> ',
      '**`code`**',
      '- [ ]\n- [x] a',
      '[ref]: https://example.com',
      '![bad](javascript:alert(1))',
      '$$\n\n$$',
    ];

    for (const md of adversarialInputs) {
      const sanitized = parseSafeMarkdownDoc(md, extensions);
      assertValidProseMirrorDoc(sanitized, schema);
      const state = EditorState.create({
        doc: schema.nodeFromJSON(sanitized),
        schema,
      });
      expect(() => state.doc.contentMatchAt(0)).not.toThrow();
    }
  });

  it('dynamically sizes code block fences and omits &nbsp; on consecutive empty paragraphs', () => {
    const { extensions, manager, schema } = createRoundtripSuite();
    const docJson: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          attrs: { language: 'markdown' },
          content: [{ type: 'text', text: '```mermaid\ngraph LR\n  A --> B\n```' }],
        },
        { type: 'paragraph', content: [] },
        { type: 'paragraph', content: [] },
        {
          type: 'codeBlock',
          attrs: { language: 'mermaid' },
          content: [{ type: 'text', text: 'graph LR\n  A --> B --> C' }],
        },
        {
          type: 'codeBlock',
          attrs: { language: 'markdown' },
          content: [{ type: 'text', text: '````ts\nconst x = 1;\n````' }],
        },
      ],
    };

    const outMd = manager.serialize(docJson);
    expect(outMd).not.toContain('&nbsp;');
    expect(outMd).toContain('````markdown\n```mermaid\ngraph LR\n  A --> B\n```\n````');
    expect(outMd).toContain('`````markdown\n````ts\nconst x = 1;\n````\n`````');

    const reparsed = parseSafeMarkdownDoc(outMd, extensions);
    assertValidProseMirrorDoc(reparsed, schema);
    const codeBlocks = (reparsed.content ?? []).filter((node) => node.type === 'codeBlock');
    expect(codeBlocks).toHaveLength(3);
    expect(codeBlocks[0]?.attrs?.['language']).toBe('markdown');
    expect(codeBlocks[0]?.content?.[0]?.text).toBe('```mermaid\ngraph LR\n  A --> B\n```');
    expect(codeBlocks[1]?.attrs?.['language']).toBe('mermaid');
    expect(codeBlocks[1]?.content?.[0]?.text).toBe('graph LR\n  A --> B --> C');
    expect(codeBlocks[2]?.content?.[0]?.text).toBe('````ts\nconst x = 1;\n````');

    const legacyNbspParsed = parseSafeMarkdownDoc('First\n\n&nbsp;\n\nSecond', extensions);
    assertValidProseMirrorDoc(legacyNbspParsed, schema);
    expect(manager.serialize(legacyNbspParsed)).not.toContain('&nbsp;');
  });
});
