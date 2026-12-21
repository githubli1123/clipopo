import type { Editor, JSONContent } from '@tiptap/react';
import { markdownToDocJson } from '../../markdown-codec/index.js';
import { classifyPastedClipboard } from './paste-classify.js';

/**
 * 剪贴板粘贴分流入口，三态判定与阈值细节见 paste-classify.ts：
 * - Markdown 源码 → 解析为合法 ProseMirror JSON 后插入（codec 构造保证
 *   结构合法，无需 sanitize 兜底）；
 * - 代码 / 源码文本 → 整体插入一个 codeBlock（缩进与等宽格式保真）；
 * - 其余 → 返回 false 交由 ProseMirror 默认粘贴。
 */
export function tryHandleMarkdownPaste(editor: Editor, event: ClipboardEvent): boolean {
  if (editor.isActive('codeBlock')) {
    return false;
  }
  const text = (event.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n');
  const html = event.clipboardData?.getData('text/html') ?? '';
  const verdict = classifyPastedClipboard(text, html);
  let inserted = false;
  if (verdict.kind === 'markdown') {
    inserted = insertPastedMarkdown(editor, text);
  } else if (verdict.kind === 'codeBlock') {
    inserted = insertPastedCodeBlock(editor, text, verdict.language);
  }
  if (!inserted) {
    return false;
  }
  event.preventDefault();
  return true;
}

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
  } catch (err: unknown) {
    console.error('[clipopo][paste] insertPastedMarkdown failed', err);
    return false;
  }
}

/** 源码文本整体进一个 codeBlock：不走单段落 inline 化，保住多行结构。 */
export function insertPastedCodeBlock(
  editor: Editor,
  text: string,
  language: string | null,
): boolean {
  const value = text.replace(/\n+$/, '');
  if (!value.trim()) {
    return false;
  }
  const node: JSONContent = {
    type: 'codeBlock',
    attrs: { language },
    content: [{ type: 'text', text: value }],
  };
  return editor.chain().focus().insertContent(node).run();
}
