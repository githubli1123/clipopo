import { describe, expect, it } from 'vitest';
import { markdownToDocJson, type DocNode } from '../../markdown-codec/index.js';
import { classifyPastedClipboard } from './paste-classify.js';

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

const RENDERED_RICH_HTML = [
  '<h1>clipopo 架构与数据结构全景</h1>',
  '<h2>1. 包结构与依赖边界（分层拓扑）</h2>',
  '<p>核心原则：<strong>依赖只能向下</strong>，<code>shared</code> 是零依赖地基。</p>',
  '<table><tr><td>桌面本地</td><td>LocalDocument</td></tr></table>',
].join('');

const SVG_RICH_HTML =
  '<h1>clipopo</h1><svg><foreignObject><div><p>应用层</p></div></foreignObject></svg>';

const PY_SCRIPT = '# 计算总数\ntotal = 1 + 2\nprint(total)';
const PY_PRE_HTML =
  '<pre><code class="language-python"># 计算总数\ntotal = 1 + 2\nprint(total)</code></pre>';

const MD_FILE_SOURCE = [
  '# 标题',
  '',
  '正文段落，含 **加粗**。',
  '',
  '```js',
  'console.log(1)',
  '```',
].join('\n');
const MD_FILE_PRE_HTML = `<pre><code class="language-markdown">${MD_FILE_SOURCE}</code></pre>`;

const PROSE_MD_SOURCE = '# 只有标题\n\n和普通段落，没有围栏。';
const PROSE_PRE_HTML = `<pre><code>${PROSE_MD_SOURCE}</code></pre>`;

const MERMAID_ONLY_SOURCE = '```mermaid\nflowchart TD\n  A --> B\n```';

/** 用户实测样例：AI 工具终端输出（Read/Completed 事件 + 缩进 JSON）。 */
const TERMINAL_OUTPUT = [
  '我先快速浏览项目核心文档和包结构。',
  '',
  'Read',
  'Completed with input: {',
  '  "path": "D:\\project\\clipopo\\docs\\spec.md"',
  '  "view_range": [1, 80]',
  '}',
  '',
  'Find files matching `packages/{shared,core}/src/**/*.ts`',
  '',
  '"Ask User" failed',
  'Completed with input: {',
  '  "message": "确认几个关键点",',
  '  "requestedSchema": {',
  '    "properties": {',
  '      "audience": "self",',
  '      "depth": "medium"',
  '    }',
  '  }',
  '}',
].join('\n');

const KIND = (plain: string, html: string): string => classifyPastedClipboard(plain, html).kind;
const LANG = (plain: string, html: string): string | null =>
  classifyPastedClipboard(plain, html).language;

describe('classifyPastedClipboard', () => {
  it('AI 复制按钮 / 编辑器复制：源码 + 渲染富 HTML 双表示 → 按 Markdown 解析', () => {
    expect(KIND(SAMPLE_ARCHITECTURE_MD, RENDERED_RICH_HTML)).toBe('markdown');
    expect(KIND(SAMPLE_ARCHITECTURE_MD, SVG_RICH_HTML)).toBe('markdown');
    expect(KIND(SAMPLE_ARCHITECTURE_MD, '')).toBe('markdown');
  });

  it('普通文本与网页富文本（无 Markdown 源码特征）→ 默认路径', () => {
    expect(KIND('Hello world', '')).toBe('default');
    expect(KIND('https://example.com', '')).toBe('default');
    expect(KIND('Title\nNormal sentence', '<h2>Title</h2><p>Normal sentence</p>')).toBe('default');
    expect(KIND('- plain list item\n- another', '')).toBe('default');
    expect(KIND('> A lone quote', '')).toBe('default');
  });

  it('IDE 复制代码（<pre> 包装）→ 整体转代码块并携带语言', () => {
    expect(KIND(PY_SCRIPT, PY_PRE_HTML)).toBe('codeBlock');
    expect(LANG(PY_SCRIPT, PY_PRE_HTML)).toBe('python');
  });

  it('VS Code 复制 .md 文件（pre 包装但含结构性强特征）→ 放行为 Markdown 解析', () => {
    expect(KIND(MD_FILE_SOURCE, MD_FILE_PRE_HTML)).toBe('markdown');
  });

  it('pre 包装的纯散文 .md（无结构性特征）→ 转代码块，语言未知', () => {
    expect(KIND(PROSE_MD_SOURCE, PROSE_PRE_HTML)).toBe('codeBlock');
    expect(LANG(PROSE_MD_SOURCE, PROSE_PRE_HTML)).toBeNull();
  });

  it('网页展示源码（富 HTML 逐字含特征行）→ 否决 Markdown 解析走默认路径', () => {
    const tutorialHtml =
      '<p>下面是示例：</p><pre><code># 演示标题\n\n&gt; [!NOTE] 提示\n\n正文示例。</code></pre>';
    expect(KIND('# 演示标题\n\n> [!NOTE] 提示\n\n正文示例。', tutorialHtml)).toBe('default');
  });

  it('Mermaid 围栏为硬信号：即便富 HTML 逐字包含也按 Markdown 解析', () => {
    const showingSourceHtml =
      '<p>代码如下：</p><pre><code>```mermaid\nflowchart TD\n  A --&gt; B\n```</code></pre>';
    expect(KIND(MERMAID_ONLY_SOURCE, showingSourceHtml)).toBe('markdown');
  });

  it('无富 HTML 的终端输出 / JSON 文本 → 自动转代码块', () => {
    expect(KIND(TERMINAL_OUTPUT, '')).toBe('codeBlock');
    expect(LANG(TERMINAL_OUTPUT, '')).toBeNull();
    expect(KIND('{\n  "name": "clipopo",\n  "port": 8080\n}', '')).toBe('codeBlock');
    expect(LANG('{\n  "name": "clipopo",\n  "port": 8080\n}', '')).toBe('json');
  });

  it('英文会议纪要（含 let/Note: 行）不被误转代码块', () => {
    const meetingNote = [
      'Kickoff sync notes',
      'Date: 2026-12-18',
      'Owner: Alice',
      'Note: we should let the team know about the schedule change.',
      'The deadline for phase one remains next Friday.',
      'Bob will confirm the venue and send the invite.',
      'If anything is unclear, reach out to me after the call.',
      'Action: Charlie to draft the budget by Monday.',
    ].join('\n');
    expect(KIND(meetingNote, '')).toBe('default');
  });

  it('句读守卫独立生效：行首 let/return 且键行占比达标也保持默认路径', () => {
    const mixedProse = [
      'let me check the venue.',
      'return the form by Friday.',
      'Date: 2026-12-18',
      'Owner: Alice.',
    ].join('\n');
    expect(KIND(mixedProse, '')).toBe('default');
  });

  it('mermaid 围栏后允许空格仍构成硬信号；语言提取不被 my- 前缀误取', () => {
    const spacedMermaid = '``` mermaid\nflowchart TD\n  A --> B\n```';
    const showingHtml =
      '<p>代码：</p><pre><code>``` mermaid\nflowchart TD\n  A --&gt; B\n```</code></pre>';
    expect(KIND(spacedMermaid, showingHtml)).toBe('markdown');
    const myLangHtml = '<pre><code class="my-language-foo"># 注释\ncode</code></pre>';
    expect(LANG('# 注释\ncode', myLangHtml)).toBeNull();
  });

  it('span-only 富 HTML 视为在场富文本，不触发纯文本代码块路径', () => {
    expect(KIND(TERMINAL_OUTPUT, '<span>Read</span><span>Completed</span>')).toBe('default');
  });

  it('CRLF 归一后终端输出仍转代码块', () => {
    const crlfText = TERMINAL_OUTPUT.replace(/\n/g, '\r\n');
    expect(KIND(crlfText, '')).toBe('codeBlock');
  });

  it('$$ 数学块为硬信号：富 HTML 逐字包含也按 Markdown 解析', () => {
    const mathSource = '$$\nx^2 + y^2 = r^2\n$$';
    const showingSourceHtml = '<p>公式如下：</p><pre><code>$$\nx^2 + y^2 = r^2\n$$</code></pre>';
    expect(KIND(mathSource, showingSourceHtml)).toBe('markdown');
  });

  it('中文全角缩进段、聊天记录、多行地址 → 保持默认路径', () => {
    expect(KIND('　　这是一段缩进的中文段落。\n　　第二行依然用全角空格开头。', '')).toBe(
      'default',
    );
    expect(KIND('Alice: 方案怎么样？\nBob: 我觉得还行。\nAlice: 下周再聊。', '')).toBe('default');
    expect(
      KIND('北京市海淀区中关村大街 1 号\n上海市浦东新区世纪大道 100 号\n深圳市南山区科技园', ''),
    ).toBe('default');
    expect(KIND('    静夜思\n    床前明月光\n    疑是地上霜', '')).toBe('default');
  });
});

describe('architecture Markdown paste parse', () => {
  it('parses Mermaid fences, GFM tables, and bold+code cleanly', () => {
    const doc = markdownToDocJson(SAMPLE_ARCHITECTURE_MD);
    const blocks = doc.content ?? [];
    const codeBlocks = blocks.filter((node: DocNode) => node.type === 'codeBlock');
    expect(codeBlocks.length).toBe(2);
    expect(codeBlocks.every((node: DocNode) => node.attrs?.['language'] === 'mermaid')).toBe(true);
    expect(blocks.some((node: DocNode) => node.type === 'table')).toBe(true);
  });

  it('classifies ClipQueueService Markdown with bold+code, ts fence, and mermaid sequenceDiagram as markdown', () => {
    const clipQueueMd = [
      '**`ClipQueueService` 自己既不会剪网页，也不会刷新界面。**',
      '',
      '## `clipService`:干活的“手”',
      '',
      '1. **真正执行剪藏** — `pump()` 里：',
      '   ```ts',
      '   const res = await this.deps.clipService.clipUrl({ url: next.url });',
      '   ```',
      '',
      '```mermaid',
      'sequenceDiagram',
      '    UI->>Q: 入队',
      '```',
    ].join('\n');

    expect(classifyPastedClipboard(clipQueueMd, '').kind).toBe('markdown');
    expect(
      classifyPastedClipboard(
        clipQueueMd,
        '<p><strong><code>ClipQueueService</code></strong></p><svg><text>UI</text></svg>',
      ).kind,
    ).toBe('markdown');
  });
});
