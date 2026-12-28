import hljs from 'highlight.js/lib/common';
import { CheckIcon, CodeIcon, CopyIcon, EyeIcon } from '@phosphor-icons/react';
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
      window.setTimeout(() => setCopied(false), 1200);
    });
  }

  return (
    <div className="prose-code-block">
      <div className="prose-code-header" contentEditable={false}>
        <span className="prose-code-lang-label">{language || 'text'}</span>
        <div className="prose-code-actions">
          {isMermaid && (
            <button
              type="button"
              className="prose-code-copy-btn"
              onClick={() => setShowSource((prev) => !prev)}
            >
              {showSource ? (
                <EyeIcon size={14} aria-hidden="true" />
              ) : (
                <CodeIcon size={14} aria-hidden="true" />
              )}
              <span>{showSource ? '查看图表' : '查看源码'}</span>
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
      {(!isMermaid || showSource) && (
        <pre>
          <code dangerouslySetInnerHTML={{ __html: highlighted }} />
        </pre>
      )}
      {isMermaid && !showSource && <MermaidPreview code={code} />}
    </div>
  );
}
