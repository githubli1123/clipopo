import { useEditorState, type Editor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import {
  CodeIcon,
  HighlighterIcon,
  LinkSimpleBreakIcon,
  LinkSimpleIcon,
  QuotesIcon,
  TextBIcon,
  TextHThreeIcon,
  TextHTwoIcon,
  TextItalicIcon,
  TextStrikethroughIcon,
  TextSubscriptIcon,
  TextSuperscriptIcon,
} from '@phosphor-icons/react';
import { useMemo, useState, type ComponentProps, type FormEvent, type JSX } from 'react';
import { isSafeEditorLinkUrl } from '../../utils/markdown.js';

type BubbleMenuShouldShow = NonNullable<ComponentProps<typeof BubbleMenu>['shouldShow']>;

const shouldShowBubbleMenu: BubbleMenuShouldShow = ({ editor: ed, state }) => {
  if (!ed.isEditable) {
    return false;
  }
  const { selection } = state;
  if (selection.empty || ed.isActive('codeBlock')) {
    return false;
  }
  return !('node' in selection);
};

interface EditorBubbleMenuProps {
  readonly editor: Editor;
}

export function EditorBubbleMenu({ editor }: EditorBubbleMenuProps): JSX.Element {
  const [linkEditing, setLinkEditing] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);

  const bubbleMenuOptions = useMemo(
    () => ({
      placement: 'top' as const,
      offset: 8,
      onHide: () => {
        setLinkEditing(false);
        setLinkError(null);
      },
    }),
    [],
  );

  const active = useEditorState({
    editor,
    selector: (ctx) => ({
      bold: ctx.editor.isActive('bold'),
      italic: ctx.editor.isActive('italic'),
      strike: ctx.editor.isActive('strike'),
      code: ctx.editor.isActive('code'),
      highlight: ctx.editor.isActive('highlight'),
      subscript: ctx.editor.isActive('subscript'),
      superscript: ctx.editor.isActive('superscript'),
      link: ctx.editor.isActive('link'),
      h2: ctx.editor.isActive('heading', { level: 2 }),
      h3: ctx.editor.isActive('heading', { level: 3 }),
      blockquote: ctx.editor.isActive('blockquote'),
    }),
  });

  function openLinkEditor(): void {
    const existingHref: unknown = editor.getAttributes('link')['href'];
    setLinkUrl(typeof existingHref === 'string' ? existingHref : '');
    setLinkError(null);
    setLinkEditing(true);
  }

  function submitLink(e: FormEvent): void {
    e.preventDefault();
    const trimmed = linkUrl.trim();
    if (!trimmed) {
      editor.chain().focus().unsetLink().run();
      setLinkEditing(false);
      return;
    }
    const candidate =
      /^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith('#') || trimmed.startsWith('/')
        ? trimmed
        : `https://${trimmed}`;
    if (!isSafeEditorLinkUrl(candidate)) {
      setLinkError('仅支持 http / https / mailto 或站内锚点链接');
      return;
    }
    editor.chain().focus().setLink({ href: candidate }).run();
    setLinkEditing(false);
    setLinkError(null);
  }

  return (
    <BubbleMenu editor={editor} shouldShow={shouldShowBubbleMenu} options={bubbleMenuOptions}>
      <div className="prose-bubble-menu">
        {linkEditing ? (
          <form className="prose-bubble-link-form" onSubmit={submitLink}>
            <input
              type="text"
              aria-label="链接地址"
              value={linkUrl}
              onChange={(e) => {
                setLinkUrl(e.target.value);
                if (linkError) setLinkError(null);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setLinkEditing(false);
                  setLinkError(null);
                  editor.commands.focus();
                }
              }}
              placeholder="输入 https:// 链接..."
              autoFocus
            />
            <button type="submit" className="prose-bubble-action">
              确定
            </button>
            <button
              type="button"
              className="prose-bubble-action"
              onClick={() => {
                setLinkEditing(false);
                setLinkError(null);
                editor.commands.focus();
              }}
            >
              取消
            </button>
            {linkError && <span className="prose-media-error">{linkError}</span>}
          </form>
        ) : (
          <>
            <button
              type="button"
              className={`prose-bubble-btn ${active.bold ? 'is-active' : ''}`}
              aria-label="加粗"
              aria-pressed={active.bold}
              title="加粗"
              onClick={() => editor.chain().focus().toggleBold().run()}
            >
              <TextBIcon size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`prose-bubble-btn ${active.italic ? 'is-active' : ''}`}
              aria-label="斜体"
              aria-pressed={active.italic}
              title="斜体"
              onClick={() => editor.chain().focus().toggleItalic().run()}
            >
              <TextItalicIcon size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`prose-bubble-btn ${active.strike ? 'is-active' : ''}`}
              aria-label="删除线"
              aria-pressed={active.strike}
              title="删除线"
              onClick={() => editor.chain().focus().toggleStrike().run()}
            >
              <TextStrikethroughIcon size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`prose-bubble-btn ${active.code ? 'is-active' : ''}`}
              aria-label="行内代码"
              aria-pressed={active.code}
              title="行内代码"
              onClick={() => editor.chain().focus().toggleCode().run()}
            >
              <CodeIcon size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`prose-bubble-btn ${active.highlight ? 'is-active' : ''}`}
              aria-label="高亮"
              aria-pressed={active.highlight}
              title="高亮 (==文本==)"
              onClick={() => editor.chain().focus().toggleHighlight().run()}
            >
              <HighlighterIcon size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`prose-bubble-btn ${active.subscript ? 'is-active' : ''}`}
              aria-label="下标"
              aria-pressed={active.subscript}
              title="下标"
              onClick={() => editor.chain().focus().toggleSubscript().run()}
            >
              <TextSubscriptIcon size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`prose-bubble-btn ${active.superscript ? 'is-active' : ''}`}
              aria-label="上标"
              aria-pressed={active.superscript}
              title="上标"
              onClick={() => editor.chain().focus().toggleSuperscript().run()}
            >
              <TextSuperscriptIcon size={14} aria-hidden="true" />
            </button>
            <span className="prose-bubble-sep" aria-hidden="true" />
            <button
              type="button"
              className={`prose-bubble-btn ${active.h2 ? 'is-active' : ''}`}
              aria-label="标题 2"
              aria-pressed={active.h2}
              title="标题 2"
              onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
            >
              <TextHTwoIcon size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`prose-bubble-btn ${active.h3 ? 'is-active' : ''}`}
              aria-label="标题 3"
              aria-pressed={active.h3}
              title="标题 3"
              onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
            >
              <TextHThreeIcon size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`prose-bubble-btn ${active.blockquote ? 'is-active' : ''}`}
              aria-label="引用"
              aria-pressed={active.blockquote}
              title="引用"
              onClick={() => editor.chain().focus().toggleBlockquote().run()}
            >
              <QuotesIcon size={14} aria-hidden="true" />
            </button>
            <span className="prose-bubble-sep" aria-hidden="true" />
            <button
              type="button"
              className={`prose-bubble-btn ${active.link ? 'is-active' : ''}`}
              aria-label="设置链接"
              aria-pressed={active.link}
              title="设置链接"
              onClick={openLinkEditor}
            >
              <LinkSimpleIcon size={14} aria-hidden="true" />
            </button>
            {active.link && (
              <button
                type="button"
                className="prose-bubble-btn"
                aria-label="移除链接"
                title="移除链接"
                onClick={() => editor.chain().focus().unsetLink().run()}
              >
                <LinkSimpleBreakIcon size={14} aria-hidden="true" />
              </button>
            )}
          </>
        )}
      </div>
    </BubbleMenu>
  );
}
