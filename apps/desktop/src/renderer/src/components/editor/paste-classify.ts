/**
 * 剪贴板粘贴三态分类器（纯函数）。判定顺序：
 * 1. `<pre>` 包装（IDE / 终端 / 复制按钮来源）→ 结构性强特征在场时放行为
 *    Markdown 解析（VS Code 复制 `.md` 文件场景），否则整体转代码块。
 * 2. 强 Markdown 特征（Typora 语义：剪贴板里有源码就按源码解析）→ 富 HTML
 *    逐字包含特征行（网页在"展示源码"）时否决，Mermaid 围栏与 `$$` 块为
 *    不可否决的硬信号。
 * 3. 无任何 HTML 标签的多行纯文本达到代码特征阈值 → 整体转代码块；
 *    行尾句读占比高的散文直接拒绝。中文缩进段与聊天记录永远不受影响，
 *    宁可漏判。
 */

export type PasteKind = 'markdown' | 'codeBlock' | 'default';

export interface PasteClassification {
  readonly kind: PasteKind;
  readonly language: string | null;
}

const FENCE_BLOCK_RE = /(?:^|\n)[ \t]*(```+|~~~+)[^\n]*\n[\s\S]*?\n[ \t]*\1[ \t]*(?=\n|$)/;
const TABLE_RE = /(?:^|\n)\|[^\n]+\|\n\|[ \t:|-]+\|/;
const CALLOUT_RE = /(?:^|\n)>[ \t]*\[![A-Za-z]+\]/;
const TASK_RE = /(?:^|\n)[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+\S/;
const MATH_BLOCK_RE = /(?:^|\n)[ \t]*\$\$[ \t]*\n[\s\S]*?\n[ \t]*\$\$[ \t]*(?=\n|$)/;
const ATX_RE = /(?:^|\n)#{1,6}[ \t]+\S/;
const LINK_RE = /!?\[[^\]\n]+\]\((?:https?:\/\/|mailto:|blob:\/\/|media:\/\/|\/|#)[^)\s\n]+\)/;
const MERMAID_FENCE_RE = /(?:^|\n)[ \t]*(?:```|~~~)[ \t]*mermaid[^\n]*\n/;

const STRUCTURAL_RES: readonly RegExp[] = [
  FENCE_BLOCK_RE,
  TABLE_RE,
  CALLOUT_RE,
  TASK_RE,
  MATH_BLOCK_RE,
];
const STRONG_RES: readonly RegExp[] = [...STRUCTURAL_RES, ATX_RE, LINK_RE];
const HARD_RES: readonly RegExp[] = [MERMAID_FENCE_RE, MATH_BLOCK_RE];

/** 逐字否决的采样行：行内出现这些语法形态才参与"html 是否在展示源码"判定。 */
const SYNTAX_LINE_RES: readonly RegExp[] = [
  /^\s{0,3}#{1,6}[ \t]+\S/,
  /^\s*(?:```|~~~)/,
  /^\s*\|[^\n]*\|\s*$/,
  /^\s*>[ \t]*\[![A-Za-z]+\]/,
  /^\s*[-*+][ \t]+\[[ xX]\][ \t]+\S/,
  /!?\[[^\]\n]+\]\((?:https?:\/\/|mailto:|blob:\/\/|media:\/\/|\/|#)[^)\s\n]+\)/,
];

const BLOCK_TAG_RE = /<(?:h[1-6]|p|ul|ol|table|blockquote|div|pre|section|article|hr)\b/i;

const LOG_LINE_RE = /^\s*[?[]?(?:INFO|WARN|ERROR|DEBUG|TRACE)]?:/;
const TIMESTAMP_LINE_RE = /^\s*\d{4}-\d{2}-\d{2}[T ]/;
/** 行首锚定的代码关键词（含 shebang）；散文句中的 let/return/from 不会命中。 */
const CODE_KEYWORD_RE =
  /^\s*(?:(?:def|class|import|function|const|var|let|return|elif|fn|func)\b|#!\/)/;
const YAML_KEY_RE = /^\s*[A-Za-z_][\w.-]*:\s/;
const QUOTED_KEY_RE = /^\s*"[^"]+"\s*:/;
const ASCII_SYMBOL_RE = /[{}[\]<>=;|&]/;
const TREE_LINE_RE = /[│├└─]/;
/** 行尾句读（含收尾引号/括号）：多数行以此结尾的文本按散文处理。 */
const PROSE_END_RE = /[.!?。！？…]['"”』）)]?\s*$/;
const ANY_TAG_RE = /<\/?[a-z][\w:-]*\b/i;

function hitsAny(text: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((re) => re.test(text));
}

function stripHtmlShell(html: string): string {
  let out = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<meta[^>]*>/gi, '');
  const htmlStart = out.search(/<html\b/i);
  if (htmlStart >= 0) {
    out = out.slice(htmlStart).replace(/<\/?html[^>]*>/gi, '');
  }
  out = out.replace(/<head\b[\s\S]*?<\/head>/gi, '').replace(/<\/?body[^>]*>/gi, '');
  return out.trim();
}

interface PreWrapped {
  readonly language: string | null;
}

/** html 主体是否为单个 `<pre>`（或 white-space:pre 的 div）包装的源码。 */
function detectPreWrappedHtml(html: string): PreWrapped | null {
  if (!html.trim()) {
    return null;
  }
  const shell = stripHtmlShell(html);
  const open = /^(?:<pre\b[^>]*>|<div\b[^>]*white-space:\s*pre[^>]*>)/i.exec(shell);
  if (!open || !open[0]) {
    return null;
  }
  const closeTag = open[0].startsWith('<div') ? '</div>' : '</pre>';
  const closeIndex = shell.toLowerCase().lastIndexOf(closeTag);
  if (closeIndex < 0 || closeIndex + closeTag.length !== shell.length) {
    return null;
  }
  const inner = shell.slice(open[0].length, closeIndex);
  if (BLOCK_TAG_RE.test(inner)) {
    return null;
  }
  const langMatch = /(?:^|[\s"'])language-([\w#+.-]+)/i.exec(html);
  const language = langMatch?.[1];
  return { language: language ? language.toLowerCase() : null };
}

const HTML_ENTITY_RE = /&(?:lt|gt|amp|quot|#39|nbsp);/g;
const HTML_ENTITIES: Readonly<Record<string, string>> = {
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': '\u00a0',
};

function unescapeHtml(html: string): string {
  return html.replace(HTML_ENTITY_RE, (entity) => HTML_ENTITIES[entity] ?? entity);
}

/**
 * 富 HTML 是否逐字包含 Markdown 特征行（"展示源码"信号）：
 * AI 复制按钮的渲染 HTML 不含 `# 标题`、围栏等语法行，而展示源码的网页
 * （IDE、教程页）会把这些行原样保留在 `<pre>` 文本里。
 */
function isDisplayingSourceVerbatim(plain: string, html: string): boolean {
  if (!html.trim()) {
    return false;
  }
  const unescaped = unescapeHtml(html);
  let sampled = 0;
  for (const line of plain.split('\n')) {
    if (sampled >= 5) {
      return false;
    }
    if (!SYNTAX_LINE_RES.some((re) => re.test(line))) {
      continue;
    }
    sampled += 1;
    const probe = line.trim();
    if (unescaped.includes(line) || (probe.length > 0 && unescaped.includes(probe))) {
      return true;
    }
  }
  return false;
}

function isCodeLikePlainText(text: string): boolean {
  const nonEmpty = text.split('\n').filter((line) => line.trim().length > 0);
  if (nonEmpty.length < 2) {
    return false;
  }
  const total = nonEmpty.length;
  const ratio = (predicate: (line: string) => boolean): number =>
    nonEmpty.filter(predicate).length / total;
  // 散文守卫：多数行以句读收尾的文本（会议纪要、说明文）不进代码块。
  if (ratio((line) => PROSE_END_RE.test(line)) >= 0.5) {
    return false;
  }
  const first = (nonEmpty[0] ?? '').trim();
  const last = (nonEmpty[total - 1] ?? '').trim();

  let signals = 0;
  if (/^[{[]/.test(first) && /[}\]]$/.test(last)) {
    signals += 1;
  }
  if (ratio((line) => LOG_LINE_RE.test(line) || TIMESTAMP_LINE_RE.test(line)) >= 0.3) {
    signals += 1;
  }
  if (ratio((line) => CODE_KEYWORD_RE.test(line)) >= 0.1) {
    signals += 1;
  }
  if (ratio((line) => YAML_KEY_RE.test(line)) > 0.3) {
    signals += 1;
  }
  if (ratio((line) => QUOTED_KEY_RE.test(line)) >= 0.2) {
    signals += 1;
  }
  if (ratio((line) => ASCII_SYMBOL_RE.test(line)) >= 0.3) {
    signals += 1;
  }
  if (ratio((line) => (line.match(/"[^"]*"/g)?.length ?? 0) >= 2) >= 0.3) {
    signals += 1;
  }
  if (ratio((line) => TREE_LINE_RE.test(line)) >= 0.15) {
    signals += 1;
  }
  return signals >= 2;
}

function detectPlainTextLanguage(text: string): string | null {
  const nonEmpty = text.split('\n').filter((line) => line.trim().length > 0);
  const first = (nonEmpty[0] ?? '').trim();
  const last = (nonEmpty[nonEmpty.length - 1] ?? '').trim();
  if (/^[{[]/.test(first) && /[}\]]$/.test(last)) {
    return 'json';
  }
  return null;
}

export function classifyPastedClipboard(plainText: string, html: string): PasteClassification {
  const text = plainText.replace(/\r\n?/g, '\n');
  if (!text.trim()) {
    return { kind: 'default', language: null };
  }

  const preWrap = detectPreWrappedHtml(html);
  if (preWrap) {
    if (hitsAny(text, STRUCTURAL_RES)) {
      return { kind: 'markdown', language: null };
    }
    return { kind: 'codeBlock', language: preWrap.language };
  }

  if (
    hitsAny(text, STRONG_RES) &&
    (hitsAny(text, HARD_RES) || !isDisplayingSourceVerbatim(text, html))
  ) {
    return { kind: 'markdown', language: null };
  }

  if (!ANY_TAG_RE.test(html) && isCodeLikePlainText(text)) {
    return { kind: 'codeBlock', language: detectPlainTextLanguage(text) };
  }

  return { kind: 'default', language: null };
}
