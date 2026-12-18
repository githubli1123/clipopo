import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { createLowlight } from 'lowlight';
import { CodeBlockView } from './CodeBlockView.js';

export type ClipopoLowlightInstance = ReturnType<typeof createLowlight>;

/**
 * Computes a CommonMark-compliant backtick fence strictly longer than the
 * longest consecutive backtick run inside `body`, preventing inner triple
 * backticks from closing the outer code block prematurely.
 */
export function computeCodeFence(body: string): string {
  const runs = body.match(/`+/g);
  const maxRun = runs ? runs.reduce((longest, run) => Math.max(longest, run.length), 0) : 0;
  return '`'.repeat(Math.max(3, maxRun + 1));
}

const ClipopoCodeBlockBase = CodeBlockLowlight.extend({
  renderMarkdown(node, helpers) {
    const rawLang = typeof node.attrs?.['language'] === 'string' ? node.attrs['language'] : '';
    const language = rawLang.replace(/[`\r\n]/g, '').trim();
    const body =
      Array.isArray(node.content) && node.content.length > 0
        ? helpers.renderChildren(node.content)
        : '';
    const fence = computeCodeFence(body);
    if (!body) {
      return `${fence}${language}\n\n${fence}`;
    }
    return [`${fence}${language}`, body, fence].join('\n');
  },
});

export function createClipopoCodeBlock(
  withReactView: boolean,
  lowlight: ClipopoLowlightInstance,
): ReturnType<typeof CodeBlockLowlight.configure> {
  if (withReactView) {
    return ClipopoCodeBlockBase.extend({
      addNodeView() {
        return ReactNodeViewRenderer(CodeBlockView);
      },
    }).configure({ lowlight });
  }
  return ClipopoCodeBlockBase.configure({ lowlight });
}
