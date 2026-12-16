import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { Check, Copy } from 'lucide-react';
import { useState, type JSX } from 'react';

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
];

export function CodeBlockView(props: ReactNodeViewProps): JSX.Element {
  const { node, updateAttributes, editor } = props;
  const [copied, setCopied] = useState(false);
  const currentLang = typeof node.attrs['language'] === 'string' ? node.attrs['language'] : '';
  const isEditable = editor.isEditable;
  const knownLanguage = CODE_LANGUAGES.some((item) => item.value === currentLang);

  function handleCopy(): void {
    void navigator.clipboard?.writeText(node.textContent).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  }

  return (
    <NodeViewWrapper className="prose-code-block">
      <div className="prose-code-header" contentEditable={false}>
        {isEditable ? (
          <select
            className="prose-code-lang-select"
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
        <button type="button" className="prose-code-copy-btn" onClick={handleCopy} title="复制代码">
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre>
        <NodeViewContent<'code'> as="code" />
      </pre>
    </NodeViewWrapper>
  );
}
