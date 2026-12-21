import { getSchema } from '@tiptap/react';
import { describe, expect, it } from 'vitest';
import { createEditorExtensions } from '../components/editor/extensions.js';
import { docJsonToMarkdown, markdownToDocJson } from './index.js';
import type { DocNode } from './types.js';

const editorSchema = getSchema(createEditorExtensions({ headless: true }));

function assertSchemaValid(doc: DocNode): void {
  editorSchema.nodeFromJSON(doc).check();
  for (const block of doc.content ?? []) {
    editorSchema.nodeFromJSON(block).check();
  }
}

function roundtrip(md: string): { doc: DocNode; out: string } {
  const doc = markdownToDocJson(md);
  assertSchemaValid(doc);
  const out = docJsonToMarkdown(doc);
  assertSchemaValid(markdownToDocJson(out));
  return { doc, out };
}

const hash64 = 'a'.repeat(64);

describe('markdown-codec roundtrip', () => {
  it('preserves blob:// and media:// URLs verbatim while rejecting unsafe schemes', () => {
    const inputMd = [
      '# Heading One',
      '',
      `![local](blob://${hash64})`,
      '',
      '![实况图 1](media://m1)',
      '',
      '![ext](https://pic.example.com/a.png)',
      '',
      '![bad](javascript:alert(1))',
      '',
      '[safe](https://example.com)',
    ].join('\n');
    const { doc, out } = roundtrip(inputMd);
    expect(out).toContain('# Heading One');
    expect(out).toContain(`![local](blob://${hash64})`);
    expect(out).toContain('![实况图 1](media://m1)');
    expect(out).toContain('![ext](https://pic.example.com/a.png)');
    expect(out).toContain('[safe](https://example.com)');
    expect(out).not.toContain('javascript:');
    expect(doc.content?.some((n) => n.type === 'mediaBlock')).toBe(true);
  });

  it('round-trips GFM tables, task lists, fenced code blocks, and basic formatting', () => {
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
    const { out } = roundtrip(inputMd);
    const reparsed = markdownToDocJson(out);
    expect(out).toContain('## Checklist');
    expect(reparsed.content?.[0]?.content?.[0]?.text).toBe('Checklist & Table');
    expect(out).toContain('**bold**');
    expect(out).toContain('*italic*');
    expect(out).toContain('~~strike~~');
    expect(out).toContain('`inline`');
    expect(out).toContain('> A blockquote line');
    expect(out).toContain('- [ ] Open task');
    expect(out).toContain('- [x] Done task');
    expect(out).toMatch(/\|\s*Name\s*\|\s*Role\s*\|/);
    expect(out).toMatch(/\|\s*Alice\s*\|\s*Admin\s*\|/);
    expect(out).toContain('```typescript');
    expect(out).toContain('const x = 1;');
  });

  it('round-trips KaTeX inline and block math while leaving currency text untouched', () => {
    const inputMd = [
      '置换矩阵具有特殊性质 $\\mathbf{\\mathit{P}}^{- 1} = \\mathbf{\\mathit{P}}^{T}$ 即 $\\mathbf{\\mathit{P}}^{T} \\mathbf{\\mathit{P}} = \\mathbf{\\mathit{I}}$ 。',
      '',
      'Price is $100 and $200 in USD.',
      '',
      '$$',
      '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
      '$$',
    ].join('\n');
    const { doc, out } = roundtrip(inputMd);
    expect(doc.content?.[0]?.content?.some((n) => n.type === 'inlineMath')).toBe(true);
    expect(doc.content?.[1]?.content?.some((n) => n.type === 'inlineMath')).toBe(false);
    expect(doc.content?.some((n) => n.type === 'blockMath')).toBe(true);
    expect(out).toContain('$\\mathbf{\\mathit{P}}^{- 1} = \\mathbf{\\mathit{P}}^{T}$');
    expect(out).toContain('Price is $100 and $200 in USD.');
    expect(out).toContain('$$');
    expect(out).toContain('\\int_0^1 x^2 \\, dx = \\frac{1}{3}');
  });

  it('round-trips Mermaid code blocks, Obsidian Callouts, Highlight, Subscript, and Superscript', () => {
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
    const { doc, out } = roundtrip(inputMd);
    expect(doc.content?.[0]?.type).toBe('callout');
    expect(doc.content?.[0]?.attrs?.['calloutType']).toBe('note');
    expect(doc.content?.[0]?.attrs?.['title']).toBe('重要提示');
    expect(doc.content?.[1]?.type).toBe('callout');
    expect(doc.content?.[1]?.attrs?.['calloutType']).toBe('warning');
    expect(doc.content?.[2]?.type).toBe('blockquote');
    // marker 必须被剥离进 title，正文不得残留 [!TYPE]
    expect(JSON.stringify(doc.content?.[0])).not.toContain('[!NOTE]');
    expect(JSON.stringify(doc.content?.[1])).not.toContain('[!WARNING]');
    expect(out).toContain('> [!NOTE] 重要提示');
    expect(out).toContain('> 这里包含 **加粗** 与行内公式 $E = mc^2$。');
    expect(out).toContain('> [!WARNING]');
    expect(out).toContain('> 默认标题警告内容。');
    expect(out).toContain('> 普通引用块保持不变');
    expect(out).toContain('H<sub>2</sub>O');
    expect(out).toContain('mc<sup>2</sup>');
    expect(out).toContain('==高亮文本==');
    expect(out).toContain('```mermaid\nflowchart LR\n  A[Clip] --> B[Clean]\n```');
  });

  it('strips the callout marker from the body and round-trips idempotently', () => {
    const inputMd = ['> [!WARNING]', '> 默认标题警告内容。'].join('\n');
    const { doc, out } = roundtrip(inputMd);
    // 正文首段不含 marker，marker 只出现在 callout 头部一次
    expect(JSON.stringify(doc.content?.[0])).not.toContain('[!WARNING]');
    expect(out.match(/\[!WARNING\]/g)?.length).toBe(1);
    // 二次 roundtrip 输出一致，marker 不繁殖
    const out2 = docJsonToMarkdown(markdownToDocJson(out));
    expect(out2).toBe(out);
  });

  it('never escapes plain ASCII punctuation (& < _) in regular text', () => {
    const inputMd = ['Tom & Jerry < 3 ate x_yz ~~nothing~~', '', 'AT&T stays clean'].join('\n');
    const { out } = roundtrip(inputMd);
    expect(out).toContain('Tom & Jerry < 3 ate x_yz ~~nothing~~');
    expect(out).toContain('AT&T stays clean');
    expect(out).not.toContain('&amp;');
    expect(out).not.toContain('\\_');
    expect(out).not.toContain('\\<');
  });

  it('round-trips bold with full-width punctuation and bold containing inline code', () => {
    const inputMd = '这是**加粗（测试）**文字，以及**`code`**。';
    const { doc, out } = roundtrip(inputMd);
    const first = doc.content?.[0];
    expect(first?.type).toBe('paragraph');
    expect(out).toContain('**加粗（测试）**');
    expect(out).toContain('**`code`**');
    expect(out).toContain('这是');
    expect(out).toContain('文字，以及');
  });

  it('preserves linked images, footnote references, YAML frontmatter, and HTML blocks', () => {
    const inputMd = [
      '---',
      'title: 保留原文',
      '---',
      '',
      '[![badge](https://img.example.com/badge.svg)](https://example.com)',
      '',
      '正文带脚注[^1]。',
      '',
      '[^1]: 脚注定义内容。',
      '',
      '<details>',
      '<summary>点击展开</summary>',
      '</details>',
    ].join('\n');
    const { out } = roundtrip(inputMd);
    expect(out).toContain('---\ntitle: 保留原文\n---');
    expect(out).toContain('[![badge](https://img.example.com/badge.svg)](https://example.com)');
    expect(out).toContain('[^1]');
    expect(out).toContain('[^1]: 脚注定义内容。');
    expect(out).toContain('<details>');
    expect(out).toContain('<summary>点击展开</summary>');
    expect(out).toContain('</details>');
  });

  it('keeps standalone images as mediaBlock and inline images inside paragraphs', () => {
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
    const { doc, out } = roundtrip(inputMd);
    expect(doc.content?.[0]?.type).toBe('mediaBlock');
    expect(doc.content?.[1]?.type).toBe('mediaBlock');
    expect(out).toContain('![实况图 1](media://m1)');
    expect(out).toContain('![实况图 2](media://m2)');
    expect(out).toContain('![列表图](media://m3)');
    expect(out).toContain('前缀 ![行内图](media://m4) 后缀');
  });

  it('dynamically sizes code block fences per CommonMark', () => {
    const inputMd = ['````markdown', '```mermaid', 'graph LR', '  A --> B', '```', '````'].join(
      '\n',
    );
    const { out } = roundtrip(inputMd);
    expect(out).toContain('````markdown\n```mermaid\ngraph LR\n  A --> B\n```\n````');
  });

  it('handles adversarial inputs without producing invalid doc shapes', () => {
    const adversarialInputs = [
      '',
      '   ',
      '> ',
      '**`code`**',
      '- [ ]\n- [x] a',
      '[ref]: https://example.com',
      '![bad](javascript:alert(1))',
      '$$\n\n$$',
      '""',
    ];
    for (const md of adversarialInputs) {
      const { doc } = roundtrip(md);
      expect(doc.type).toBe('doc');
      expect((doc.content ?? []).length).toBeGreaterThan(0);
      const again = markdownToDocJson(docJsonToMarkdown(doc));
      expect(again.type).toBe('doc');
    }
  });

  it('drops &nbsp; placeholders from legacy documents but keeps them readable', () => {
    const { out } = roundtrip('First\n\n&nbsp;\n\nSecond');
    expect(out).not.toContain('&nbsp;');
    expect(out).toContain('First');
    expect(out).toContain('Second');
  });

  it('validates bold+code, linked code, nested duplicate marks, and Mermaid sequenceDiagram against editor schema', () => {
    const inputMd = [
      '你的直觉已经对了一半。本质就一句话：',
      '',
      '**`ClipQueueService` 自己既不会剪网页，也不会刷新界面。它只是个“调度员”。**',
      '',
      '## `clipService`:干活的“手”',
      '',
      '1. **真正执行剪藏** — `pump()` 里：',
      '   ```ts',
      '   const res = await this.deps.clipService.clipUrl({ url: next.url });',
      '   ```',
      '',
      "写成 `Pick<ClipService, 'clipUrl' | 'cancelActiveClip'>` 而不是 [`ClipService`](https://example.com)。",
      '',
      '嵌套重复标记：**outer **inner****',
      '',
      '```mermaid',
      'sequenceDiagram',
      '    participant UI as 渲染进程',
      '    participant Q as ClipQueueService',
      '    UI->>Q: 入队 3 个 URL',
      '```',
    ].join('\n');

    const { doc, out } = roundtrip(inputMd);
    expect(doc.content?.some((n) => n.type === 'codeBlock')).toBe(true);
    expect(out).toContain('**`ClipQueueService`');
    expect(out).toContain('```ts');
    expect(out).toContain('```mermaid\nsequenceDiagram');
    expect(out).not.toContain('\\`\\`\\`ts');
    expect(out).not.toContain('\\`\\`\\`mermaid');
  });
});
