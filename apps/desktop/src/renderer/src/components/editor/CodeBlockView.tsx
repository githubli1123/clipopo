import {
  NodeViewContent,
  NodeViewWrapper,
  useEditorState,
  type ReactNodeViewProps,
} from '@tiptap/react';
import { CheckIcon, CodeIcon, CopyIcon, EyeIcon } from '@phosphor-icons/react';
import { useState, type JSX } from 'react';
import { MermaidPreview } from './MermaidPreview.js';

const CODE_LANGUAGES: ReadonlyArray<{ readonly value: string; readonly label: string }> = [
  { value: '', label: 'Plain Text' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'tsx', label: 'TSX' },
  { value: 'python', label: 'Python' },
  { value: 'rust', label: 'Rust' },
  { value: 'go', label: 'Go' },
  { value: 'bash', label: 'Bash' },
  { value: 'json', label: 'JSON' },
  { value: 'sql', label: 'SQL' },
  { value: 'html', label: 'HTML' },
  { value: 'css', label: 'CSS' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'yaml', label: 'YAML' },
  { value: 'mermaid', label: 'Mermaid' },
];

type MermaidViewMode = 'split' | 'preview' | 'code';

export function CodeBlockView(props: ReactNodeViewProps): JSX.Element {
  const { node, updateAttributes, editor } = props;
  const [copied, setCopied] = useState(false);
  const [readShowSource, setReadShowSource] = useState(false);
  const [editMermaidMode, setEditMermaidMode] = useState<MermaidViewMode>('split');

  const currentLang = typeof node.attrs['language'] === 'string' ? node.attrs['language'] : '';
  const isMermaid = currentLang.toLowerCase() === 'mermaid';
  const isEditable = useEditorState({
    editor,
    selector: (ctx) => ctx.editor.isEditable,
  });
  const knownLanguage = CODE_LANGUAGES.some((item) => item.value === currentLang);

  function handleCopy(): void {
    void navigator.clipboard?.writeText(node.textContent).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  }

  function cycleEditMermaidMode(): void {
    setEditMermaidMode((prev) =>
      prev === 'split' ? 'preview' : prev === 'preview' ? 'code' : 'split',
    );
  }

  const showCode = !isMermaid || (!isEditable ? readShowSource : editMermaidMode !== 'preview');
  const showDiagram = isMermaid && (!isEditable ? !readShowSource : editMermaidMode !== 'code');

  return (
    <NodeViewWrapper className="prose-code-block">
      <div className="prose-code-header" contentEditable={false}>
        {isEditable ? (
          <select
            className="prose-code-lang-select"
            aria-label="代码语言"
            value={currentLang}
            onChange={(e) => updateAttributes({ language: e.target.value || null })}
          >
            {!knownLanguage && currentLang && <option value={currentLang}>{currentLang}</option>}
            {CODE_LANGUAGES.map((lang) => (
              <option key={lang.value || 'plain'} value={lang.value}>
                {lang.label}
              </option>
            ))}
          </select>
        ) : (
          <span className="prose-code-lang-label">{currentLang || 'text'}</span>
        )}
        <div className="prose-code-actions">
          {isMermaid && !isEditable && (
            <button
              type="button"
              className="prose-code-copy-btn"
              onClick={() => setReadShowSource((prev) => !prev)}
            >
              {readShowSource ? (
                <EyeIcon size={14} aria-hidden="true" />
              ) : (
                <CodeIcon size={14} aria-hidden="true" />
              )}
              <span>{readShowSource ? '查看图表' : '查看源码'}</span>
            </button>
          )}
          {isMermaid && isEditable && (
            <button type="button" className="prose-code-copy-btn" onClick={cycleEditMermaidMode}>
              <EyeIcon size={14} aria-hidden="true" />
              <span>
                {editMermaidMode === 'split'
                  ? '分栏预览'
                  : editMermaidMode === 'preview'
                    ? '仅预览'
                    : '仅代码'}
              </span>
            </button>
          )}
          <button
            type="button"
            className="prose-code-copy-btn"
            onClick={handleCopy}
            aria-label={copied ? '已复制代码' : '复制代码'}
            title="复制代码"
          >
            {copied ? (
              <CheckIcon size={14} aria-hidden="true" />
            ) : (
              <CopyIcon size={14} aria-hidden="true" />
            )}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
          <span className="sr-only" role="status" aria-live="polite">
            {copied ? '已复制代码' : ''}
          </span>
        </div>
      </div>
      <pre className={showCode ? undefined : 'prose-code-hidden'} hidden={!showCode}>
        <NodeViewContent<'code'> as="code" />
      </pre>
      {showDiagram && (
        <div contentEditable={false}>
          <MermaidPreview code={node.textContent} />
        </div>
      )}
    </NodeViewWrapper>
  );
}
