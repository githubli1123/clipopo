import Highlight from '@tiptap/extension-highlight';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';

export const ClipopoHighlight = Highlight;

export const ClipopoSubscript = Subscript.extend({
  markdownTokenName: 'subscript',
  markdownTokenizer: {
    name: 'subscript',
    level: 'inline',
    start: (src) => src.toLowerCase().indexOf('<sub>'),
    tokenize(src, _tokens, lexer) {
      const match = /^<sub>([\s\S]+?)<\/sub>/i.exec(src);
      if (!match?.[1]) {
        return undefined;
      }
      return {
        type: 'subscript',
        raw: match[0],
        text: match[1],
        tokens: lexer.inlineTokens(match[1]),
      };
    },
  },
  parseMarkdown(token, helpers) {
    return helpers.applyMark('subscript', helpers.parseInline(token.tokens || []));
  },
  renderMarkdown(node, helpers) {
    return `<sub>${helpers.renderChildren(node)}</sub>`;
  },
});

export const ClipopoSuperscript = Superscript.extend({
  markdownTokenName: 'superscript',
  markdownTokenizer: {
    name: 'superscript',
    level: 'inline',
    start: (src) => src.toLowerCase().indexOf('<sup>'),
    tokenize(src, _tokens, lexer) {
      const match = /^<sup>([\s\S]+?)<\/sup>/i.exec(src);
      if (!match?.[1]) {
        return undefined;
      }
      return {
        type: 'superscript',
        raw: match[0],
        text: match[1],
        tokens: lexer.inlineTokens(match[1]),
      };
    },
  },
  parseMarkdown(token, helpers) {
    return helpers.applyMark('superscript', helpers.parseInline(token.tokens || []));
  },
  renderMarkdown(node, helpers) {
    return `<sup>${helpers.renderChildren(node)}</sup>`;
  },
});
