import type { Editor, JSONContent } from '@tiptap/react';
import { sanitizeProseMirrorDocJson } from './sanitize-doc-json.js';

const FENCED_CODE_RE = /(?:^|\n)[ \t]*(```+|~~~+)[^\n]*\n[\s\S]*?\n[ \t]*\1[ \t]*(?=\n|$)/;
const BLOCK_MATH_RE = /(?:^|\n)[ \t]*\$\$[ \t]*\n[\s\S]*?\n[ \t]*\$\$[ \t]*(?=\n|$)/;
const GFM_TABLE_RE = /(?:^|\n)\|[^\n]+\|\n\|[ \t:|-]+\|/;
const ATX_HEADING_RE = /(?:^|\n)#{1,6}[ \t]+\S/;
const CALLOUT_RE = /(?:^|\n)>[ \t]*\[![A-Za-z]+\]/;
const TASK_LIST_RE = /(?:^|\n)[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+\S/;
const MD_LINK_OR_IMG_RE =
  /!?\[[^\]\n]+\]\((?:https?:\/\/|mailto:|blob:\/\/|media:\/\/|\/|#)[^)\s\n]+\)/;

const STRONG_MARKDOWN_PATTERNS: readonly RegExp[] = [
  FENCED_CODE_RE,
  BLOCK_MATH_RE,
  GFM_TABLE_RE,
  ATX_HEADING_RE,
  CALLOUT_RE,
  TASK_LIST_RE,
  MD_LINK_OR_IMG_RE,
];

const LIST_ITEM_RE = /(?:^|\n)[ \t]*(?:[-*+]|\d+\.)[ \t]+\S/;
const BLOCKQUOTE_RE = /(?:^|\n)>[ \t]+\S/;
const HORIZONTAL_RULE_RE = /(?:^|\n)[ \t]*(?:---+|\*\*\*+)[ \t]*(?=\n|$)/;
const INLINE_EMPHASIS_RE = /\*\*[^*\n]+\*\*|~~[^~\n]+~~|==[^=\n]+==/;
const INLINE_CODE_RE = /`[^`\n]+`/;
const INLINE_MATH_RE = /\$(?!\$|\s)(?:\\.|[^$\\\n])+?(?<!\s)\$(?!\d)/;

const MODERATE_MARKDOWN_PATTERNS: readonly RegExp[] = [
  LIST_ITEM_RE,
  BLOCKQUOTE_RE,
  HORIZONTAL_RULE_RE,
  INLINE_EMPHASIS_RE,
  INLINE_CODE_RE,
  INLINE_MATH_RE,
];

const RICH_HTML_RE = /<(?:h[1-6]|table|ul|ol|strong|b|em|i|a|img|blockquote)\b/i;
const SVG_HTML_RE = /<svg\b/i;

/**
 * Decides whether a clipboard paste should be parsed as Markdown source
 * instead of falling back to ProseMirror's default HTML/plain-text paste.
 */
export function shouldParsePastedMarkdown(plainText: string, html: string): boolean {
  const normalized = plainText.replace(/\r\n?/g, '\n');
  if (!normalized.trim()) {
    return false;
  }

  if (STRONG_MARKDOWN_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return true;
  }

  const moderateCount = MODERATE_MARKDOWN_PATTERNS.filter((pattern) =>
    pattern.test(normalized),
  ).length;
  const isMultiline = normalized.includes('\n');
  const moderateQualified = moderateCount >= 2 || (isMultiline && moderateCount >= 1);
  if (!moderateQualified) {
    return false;
  }

  const hasRichHtml = RICH_HTML_RE.test(html);
  const hasSvg = SVG_HTML_RE.test(html);
  return !hasRichHtml || hasSvg;
}

/**
 * Parses `plainText` as Markdown, sanitizes the resulting ProseMirror JSON, and
 * inserts it into the editor cleanly.
 */
export function insertPastedMarkdown(editor: Editor, plainText: string): boolean {
  if (!editor.markdown) {
    return false;
  }
  const safeDoc = sanitizeProseMirrorDocJson(editor.markdown.parse(plainText), editor.schema);
  const blocks = Array.isArray(safeDoc.content) ? safeDoc.content : [];
  if (blocks.length === 0) {
    return false;
  }

  const first = blocks[0];
  let payload: JSONContent[] = blocks;
  if (
    blocks.length === 1 &&
    first?.type === 'paragraph' &&
    Array.isArray(first.content) &&
    editor.state.selection.$from.parent.childCount > 0
  ) {
    payload = first.content;
  }

  return editor.chain().focus().insertContent(payload).run();
}

/**
 * Intercepts clipboard pastes that carry Markdown source (including AI chat
 * responses containing rendered `<svg>` Mermaid HTML alongside `text/plain`).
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
