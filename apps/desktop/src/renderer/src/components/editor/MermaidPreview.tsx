import type { JSX } from 'react';
import { useMermaidSvg } from '../../hooks/useMermaidSvg.js';

interface MermaidPreviewProps {
  readonly code: string;
}

export function MermaidPreview({ code }: MermaidPreviewProps): JSX.Element {
  const { svg, error, rendering } = useMermaidSvg(code);

  if (!code.trim()) {
    return <div className="prose-mermaid-empty">空白 Mermaid 图表（请输入定义）</div>;
  }

  if (error) {
    return <div className="prose-mermaid-error">{error}</div>;
  }

  if (!svg) {
    return (
      <div className="prose-mermaid-empty">{rendering ? '正在渲染图表...' : '图表加载中...'}</div>
    );
  }

  return (
    <div
      className="prose-mermaid-canvas"
      data-rendering={rendering || undefined}
      aria-busy={rendering || undefined}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
