import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { createLowlight } from 'lowlight';
import { CodeBlockView } from './CodeBlockView.js';

export type ClipopoLowlightInstance = ReturnType<typeof createLowlight>;

/**
 * 代码块：官方 `CodeBlockLowlight` + React NodeView。
 * 序列化由 markdown-codec（remark-stringify）按 CommonMark 规范
 * 自动计算围栏长度，不再需要自定义 renderMarkdown。
 */
export function createClipopoCodeBlock(
  withReactView: boolean,
  lowlight: ClipopoLowlightInstance,
): ReturnType<typeof CodeBlockLowlight.configure> {
  if (withReactView) {
    return CodeBlockLowlight.extend({
      addNodeView() {
        return ReactNodeViewRenderer(CodeBlockView);
      },
    }).configure({ lowlight });
  }
  return CodeBlockLowlight.configure({ lowlight });
}
