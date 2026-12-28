import type { Editor } from '@tiptap/react';
import {
  CheckSquareIcon,
  CodeIcon,
  GitBranchIcon,
  ImageIcon,
  InfoIcon,
  ListIcon,
  ListNumbersIcon,
  MathOperationsIcon,
  MinusIcon,
  QuotesIcon,
  SigmaIcon,
  TableIcon,
  TextHOneIcon,
  TextHThreeIcon,
  TextHTwoIcon,
} from '@phosphor-icons/react';
import type { JSX } from 'react';

export interface SlashMenuRange {
  readonly from: number;
  readonly to: number;
}

export interface SlashMenuState {
  readonly open: boolean;
  readonly query: string;
  readonly selectedIndex: number;
  readonly top: number;
  readonly left: number;
  readonly range: SlashMenuRange | null;
}

export interface SlashCommandItem {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly keywords: readonly string[];
  readonly icon: JSX.Element;
  readonly run: (ctx: {
    readonly editor: Editor;
    readonly range: SlashMenuRange;
    readonly onPickImages: () => void;
  }) => void;
}

export const SLASH_COMMANDS: readonly SlashCommandItem[] = [
  {
    id: 'h1',
    label: '一级标题',
    hint: '# H1',
    keywords: ['h1', 'heading1', 'bt', 'biaoti', '标题'],
    icon: <TextHOneIcon size={14} />,
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).setHeading({ level: 1 }).run();
    },
  },
  {
    id: 'h2',
    label: '二级标题',
    hint: '## H2',
    keywords: ['h2', 'heading2', 'bt', 'biaoti', '标题'],
    icon: <TextHTwoIcon size={14} />,
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).setHeading({ level: 2 }).run();
    },
  },
  {
    id: 'h3',
    label: '三级标题',
    hint: '### H3',
    keywords: ['h3', 'heading3', 'bt', 'biaoti', '标题'],
    icon: <TextHThreeIcon size={14} />,
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).setHeading({ level: 3 }).run();
    },
  },
  {
    id: 'bullet',
    label: '无序列表',
    hint: '- List',
    keywords: ['ul', 'bullet', 'list', 'liebiao', '列表'],
    icon: <ListIcon size={14} />,
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).toggleBulletList().run();
    },
  },
  {
    id: 'ordered',
    label: '有序列表',
    hint: '1. List',
    keywords: ['ol', 'ordered', 'number', 'list', '列表'],
    icon: <ListNumbersIcon size={14} />,
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).toggleOrderedList().run();
    },
  },
  {
    id: 'task',
    label: '任务列表',
    hint: '- [ ] Todo',
    keywords: ['todo', 'task', 'check', 'renwu', '任务'],
    icon: <CheckSquareIcon size={14} />,
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).toggleTaskList().run();
    },
  },
  {
    id: 'quote',
    label: '引用块',
    hint: '> Quote',
    keywords: ['quote', 'blockquote', 'yinyong', '引用'],
    icon: <QuotesIcon size={14} />,
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).toggleBlockquote().run();
    },
  },
  {
    id: 'code',
    label: '代码块',
    hint: '```Code',
    keywords: ['code', 'codeblock', 'daima', '代码'],
    icon: <CodeIcon size={14} />,
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).toggleCodeBlock().run();
    },
  },
  {
    id: 'mermaid',
    label: 'Mermaid 图表',
    hint: '```mermaid',
    keywords: ['mermaid', 'diagram', 'flowchart', 'sequence', 'tu', '图表', '流程图'],
    icon: <GitBranchIcon size={14} />,
    run: ({ editor, range }) => {
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertContent({
          type: 'codeBlock',
          attrs: { language: 'mermaid' },
          content: [{ type: 'text', text: 'flowchart LR\n  A[开始] --> B[处理]\n  B --> C[完成]' }],
        })
        .run();
    },
  },
  {
    id: 'inlineMath',
    label: '行内公式',
    hint: '$...$',
    keywords: ['math', 'katex', 'latex', 'inline', 'gongshi', '公式'],
    icon: <SigmaIcon size={14} />,
    run: ({ editor, range }) => {
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertContent({
          type: 'inlineMath',
          attrs: { latex: 'x^2 + y^2 = z^2' },
        })
        .run();
    },
  },
  {
    id: 'blockMath',
    label: '块级公式',
    hint: '$$...$$',
    keywords: ['math', 'katex', 'latex', 'block', 'gongshi', '公式'],
    icon: <MathOperationsIcon size={14} />,
    run: ({ editor, range }) => {
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertContent({
          type: 'blockMath',
          attrs: { latex: 'E = mc^2' },
        })
        .run();
    },
  },
  {
    id: 'callout',
    label: 'Callout 提示块',
    hint: '> [!NOTE]',
    keywords: ['callout', 'note', 'warning', 'tip', 'tishi', '提示'],
    icon: <InfoIcon size={14} />,
    run: ({ editor, range }) => {
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertContent({
          type: 'callout',
          attrs: { calloutType: 'note', title: null },
          content: [{ type: 'paragraph' }],
        })
        .run();
    },
  },
  {
    id: 'table',
    label: '表格 (3×3)',
    hint: 'Table',
    keywords: ['table', 'grid', 'biaoge', '表格'],
    icon: <TableIcon size={14} />,
    run: ({ editor, range }) => {
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
        .run();
    },
  },
  {
    id: 'hr',
    label: '分割线',
    hint: '---',
    keywords: ['hr', 'divider', 'line', 'fenge', '分割线'],
    icon: <MinusIcon size={14} />,
    run: ({ editor, range }) => {
      editor.chain().focus().deleteRange(range).setHorizontalRule().run();
    },
  },
  {
    id: 'image',
    label: '插入本地图片',
    hint: 'CAS Blob',
    keywords: ['img', 'image', 'photo', 'tupian', '图片'],
    icon: <ImageIcon size={14} />,
    run: ({ editor, range, onPickImages }) => {
      editor.chain().focus().deleteRange(range).run();
      onPickImages();
    },
  },
];

export function filterSlashCommands(query: string): readonly SlashCommandItem[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return SLASH_COMMANDS;
  }
  return SLASH_COMMANDS.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.hint.toLowerCase().includes(q) ||
      item.keywords.some((kw) => kw.includes(q)),
  );
}

interface EditorSlashMenuProps {
  readonly state: SlashMenuState;
  readonly items: readonly SlashCommandItem[];
  readonly onSelect: (item: SlashCommandItem) => void;
}

function keepOptionVisible(element: HTMLButtonElement | null) {
  element?.scrollIntoView?.({ block: 'nearest' });
}

export function EditorSlashMenu({
  state,
  items,
  onSelect,
}: EditorSlashMenuProps): JSX.Element | null {
  if (!state.open || items.length === 0) {
    return null;
  }

  return (
    <div
      className="prose-slash-menu"
      style={{ top: state.top, left: state.left }}
      role="listbox"
      aria-label="插入块菜单"
    >
      {items.map((item, idx) => (
        <button
          key={item.id}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={idx === state.selectedIndex}
          ref={idx === state.selectedIndex ? keepOptionVisible : undefined}
          className={`prose-slash-item ${idx === state.selectedIndex ? 'is-selected' : ''}`}
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(item);
          }}
        >
          <span className="prose-slash-icon">{item.icon}</span>
          <span className="prose-slash-label">{item.label}</span>
          <span className="prose-slash-hint">{item.hint}</span>
        </button>
      ))}
    </div>
  );
}
