import { MarkdownManager } from '@tiptap/markdown';
import { describe, expect, it } from 'vitest';
import { createEditorExtensions } from './extensions.js';

function createRoundtripManager(): MarkdownManager {
  return new MarkdownManager({
    extensions: createEditorExtensions({ headless: true }),
    markedOptions: { gfm: true, breaks: false },
  });
}

describe('Tiptap MarkdownManager roundtrip with ClipopoMediaNode', () => {
  it('preserves blob:// and media:// URLs verbatim across parse and serialize while rejecting unsafe schemes', () => {
    const manager = createRoundtripManager();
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

    const json = manager.parse(inputMd);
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
    const manager = createRoundtripManager();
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
    const outMd = manager.serialize(json);
    const reparsed = manager.parse(outMd);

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
});
