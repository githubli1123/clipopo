import Paragraph from '@tiptap/extension-paragraph';

/**
 * Markdown marker for empty paragraphs to preserve intentional blank lines,
 * matching `@tiptap/extension-paragraph` serialization behavior.
 */
const EMPTY_PARAGRAPH_MARKDOWN = '&nbsp;';
const NBSP_CHAR = '\u00A0';

/**
 * Extends upstream `Paragraph` only for `parseMarkdown` so standalone inline
 * images (`media://` / `blob://` / external) remain wrapped inside `<p>` rather
 * than being unwrapped as direct children of `doc` or `listItem`.
 */
export const ClipopoParagraph = Paragraph.extend({
  parseMarkdown(token, helpers) {
    const tokens = token.tokens ?? [];
    const content = helpers.parseInline(tokens);
    const firstToken = tokens[0];
    const firstContent = content[0];
    if (
      tokens.length === 1 &&
      firstToken?.type === 'text' &&
      (firstToken.raw === EMPTY_PARAGRAPH_MARKDOWN ||
        firstToken.text === EMPTY_PARAGRAPH_MARKDOWN ||
        firstToken.raw === NBSP_CHAR ||
        firstToken.text === NBSP_CHAR) &&
      content.length === 1 &&
      firstContent?.type === 'text' &&
      (firstContent.text === EMPTY_PARAGRAPH_MARKDOWN || firstContent.text === NBSP_CHAR)
    ) {
      return helpers.createNode('paragraph', undefined, []);
    }
    return helpers.createNode('paragraph', undefined, content);
  },

  renderMarkdown(node, helpers) {
    if (!node) {
      return '';
    }
    const content = Array.isArray(node.content) ? node.content : [];
    return content.length === 0 ? '' : helpers.renderChildren(content);
  },
});
