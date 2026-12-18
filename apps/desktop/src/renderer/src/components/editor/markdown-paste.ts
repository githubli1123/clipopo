import type { Editor, JSONContent } from '@tiptap/react';
import { markdownToDocJson } from '../../markdown-codec/index.js';

/**
 * 高置信度 Markdown 特征（强信号）。命中其一且剪贴板没有等价的富 HTML
 * 包装时，才按 Markdown 源码解析粘贴；普通文本与网页富文本走 ProseMirror
 * 默认粘贴路径，避免误改坏脚本/富文本内容。
 */
const STRONG_MARKDOWN_PATTERNS: readonly RegExp[] = [
  /(?:^|\n)[ \t]*(```+|~~~+)[^\n]*\n[\s\S]*?\n[ \t]*\1[ \t]*(?=\n|$)/,
  /(?:^|\n)\|[^\n]+\|\n\|[ \t:|-]+\|/,
  /(?:^|\n)#{1,6}[ \t]+\S/,
  /(?:^|\n)>[ \t]*\[![A-Za-z]+\]/,
  /(?:^|\n)[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+\S/,
  /!?\[[^\]\n]+\]\((?:https?:\/\/|mailto:|blob:\/\/|media:\/\/|\/|#)[^)\s\n]+\)/,
  /(?:^|\n)[ \t]*\$\$[ \t]*\n[\s\S]*?\n[ \t]*\$\$[ \t]*(?=\n|$)/,
];

const RICH_HTML_RE = /<(?:h[1-6]|table|ul|ol|strong|b|em|i|a|img|blockquote)\b/i;
const SVG_HTML_RE = /<svg\b/i;

export function shouldParsePastedMarkdown(plainText: string, html: string): boolean {
  const normalized = plainText.replace(/\r\n?/g, '\n');
  if (!normalized.trim()) {
    return false;
  }
  if (!STRONG_MARKDOWN_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return false;
  }
  const hasRichHtml = RICH_HTML_RE.test(html);
  const hasSvg = SVG_HTML_RE.test(html);
  return !hasRichHtml || hasSvg;
}

/**
 * 把 Markdown 源码解析为合法 ProseMirror JSON 后插入编辑器；
 * codec 构造保证结构合法，无需旧的 sanitize 兜底。
 */
export function insertPastedMarkdown(editor: Editor, plainText: string): boolean {
  try {
    const doc = markdownToDocJson(plainText);
    const blocks = (doc.content ?? []) as readonly JSONContent[];
    if (blocks.length === 0) {
      return false;
    }
    const first = blocks[0];
    let payload: readonly JSONContent[] = blocks;
    if (
      blocks.length === 1 &&
      first?.type === 'paragraph' &&
      Array.isArray(first.content) &&
      editor.state.selection.$from.parent.childCount > 0
    ) {
      payload = first.content;
    }
    return editor.chain().focus().insertContent(payload).run();
  } catch {
    return false;
  }
}

/**
 * 拦截携带 Markdown 源码的粘贴（包括 AI 聊天输出的、text/plain 里带
 * Mermaid 源码而 text/html 里只有渲染后 `<svg>` 的富文本）。
 */
export function tryHandleMarkdownPaste(editor: Editor, event: ClipboardEvent): boolean {
  if (editor.isActive('codeBlock')) {
    return false;
  }
  const plainText = event.clipboardData?.getData('text/plain') ?? '';
  const html = event.clipboardData?.getData('text/html') ?? '';
  if (!shouldParsePastedMarkdown(plainText, html)) {
    return false;
  }
  if (!insertPastedMarkdown(editor, plainText)) {
    return false;
  }
  event.preventDefault();
  return true;
}
