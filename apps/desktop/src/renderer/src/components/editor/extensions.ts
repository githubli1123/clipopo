import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Markdown } from '@tiptap/markdown';
import { ReactNodeViewRenderer, type AnyExtension } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { common, createLowlight } from 'lowlight';
import { isSafeEditorLinkUrl } from '../../utils/markdown.js';
import { CodeBlockView } from './CodeBlockView.js';
import { createCalloutNode } from './callout-node.js';
import { createClipopoMediaNode } from './clipopo-media-node.js';
import { ClipopoParagraph } from './clipopo-paragraph.js';
import { HeadingIdsExtension } from './heading-ids-extension.js';
import { createBlockMathNode, createInlineMathNode } from './math-nodes.js';
import { ClipopoHighlight, ClipopoSubscript, ClipopoSuperscript } from './text-marks.js';

const sharedLowlight = createLowlight(common);

export const CLIPOPO_MARKED_OPTIONS = {
  gfm: true,
  breaks: false,
} as const;

export function createEditorExtensions(options?: { readonly headless?: boolean }): AnyExtension[] {
  const headless = options?.headless === true;

  const codeBlockExt = headless
    ? CodeBlockLowlight.configure({ lowlight: sharedLowlight })
    : CodeBlockLowlight.extend({
        addNodeView() {
          return ReactNodeViewRenderer(CodeBlockView);
        },
      }).configure({ lowlight: sharedLowlight });

  const extensions: AnyExtension[] = [
    StarterKit.configure({
      codeBlock: false,
      paragraph: false,
      link: {
        openOnClick: true,
        autolink: true,
        isAllowedUri: (url) => isSafeEditorLinkUrl(url),
        shouldAutoLink: (url) => isSafeEditorLinkUrl(url),
      },
    }),
    ClipopoParagraph,
    Markdown.configure({
      markedOptions: CLIPOPO_MARKED_OPTIONS,
    }),
    codeBlockExt,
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
    ClipopoHighlight,
    ClipopoSubscript,
    ClipopoSuperscript,
    createInlineMathNode(!headless),
    createBlockMathNode(!headless),
    createCalloutNode(!headless),
    createClipopoMediaNode(!headless),
  ];

  if (!headless) {
    extensions.push(HeadingIdsExtension);
  }

  return extensions;
}
