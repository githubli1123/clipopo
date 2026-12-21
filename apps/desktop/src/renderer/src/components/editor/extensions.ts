import Code from '@tiptap/extension-code';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import Highlight from '@tiptap/extension-highlight';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { type AnyExtension } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { common, createLowlight } from 'lowlight';
import { isSafeEditorLinkUrl } from '../../utils/markdown.js';
import { createCalloutNode } from './callout-node.js';
import { createClipopoCodeBlock } from './clipopo-code-block.js';
import { HeadingIdsExtension } from './heading-ids-extension.js';
import { createBlockMathNode, createInlineMathNode } from './math-nodes.js';
import { createInlineImageNode, createMediaBlockNode } from './media-nodes.js';
import { RawMarkdownBlockNode } from './raw-markdown-block.js';

const sharedLowlight = createLowlight(common);

/**
 * 编辑器扩展注册表。Markdown 编解码已整体移交 markdown-codec
 * （remark/unified），此处仅保留 Schema + NodeView + 输入规则。
 * `headless` 模式剥离 React NodeView，供纯逻辑测试使用。
 */
export function createEditorExtensions(options?: { readonly headless?: boolean }): AnyExtension[] {
  const headless = options?.headless === true;
  const extensions: AnyExtension[] = [
    StarterKit.configure({
      codeBlock: false,
      code: false,
      link: {
        openOnClick: false,
        autolink: true,
        isAllowedUri: (url) => isSafeEditorLinkUrl(url),
        shouldAutoLink: (url) => isSafeEditorLinkUrl(url),
      },
    }),
    Code.extend({ excludes: 'code' }),
    createClipopoCodeBlock(!headless, sharedLowlight),
    Table.configure({
      resizable: false,
    }),
    TableRow,
    TableHeader,
    TableCell,
    TaskList,
    TaskItem.configure({
      nested: true,
    }),
    Highlight,
    Subscript,
    Superscript,
    createInlineMathNode(!headless),
    createBlockMathNode(!headless),
    createCalloutNode(!headless),
    createInlineImageNode(!headless),
    createMediaBlockNode(!headless),
    RawMarkdownBlockNode,
  ];

  if (!headless) {
    extensions.push(HeadingIdsExtension);
  }

  return extensions;
}
