import hljs from 'highlight.js/lib/common';
import { Check, Code2, Copy, Eye } from 'lucide-react';
import { useState, type JSX } from 'react';
import { MermaidPreview } from '../editor/MermaidPreview.js';

function escapeHtml(code: string): string {
  return code
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function ReaderCodeBlock(props: { language: string; code: string }): JSX.Element {
  const { language, code } = props;
  const [copied, setCopied] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const isMermaid = language.toLowerCase() === 'mermaid';

  const known = language.length > 0 && hljs.getLanguage(language);
  const highlighted = known
    ? hljs.highlight(code, { language, ignoreIllegals: true }).value
    : escapeHtml(code);

  function handleCopy(): void {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  }

  return (
    <div className="prose-code-block">
      <div className="prose-code-header" contentEditable={false}>
        <span className="prose-code-lang-label">{language || 'text'}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {isMermaid && (
            <button
              type="button"
              className="prose-code-copy-btn"
              onClick={() => setShowSource((prev) => !prev)}
            >
              {showSource ? <Eye size={12} /> : <Code2 size={12} />}
              <span>{showSource ? '查看图表' : '查看源码'}</span>
            </button>
          )}
          <button
            type="button"
            className="prose-code-copy-btn"
            onClick={handleCopy}
            title="复制代码"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </div>
      </div>
      {(!isMermaid || showSource) && (
        <pre>
          <code dangerouslySetInnerHTML={{ __html: highlighted }} />
        </pre>
      )}
      {isMermaid && !showSource && <MermaidPreview code={code} />}
    </div>
  );
}
