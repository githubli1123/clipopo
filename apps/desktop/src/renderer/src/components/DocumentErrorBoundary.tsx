import { Component, type ErrorInfo, type ReactNode } from 'react';

interface DocumentErrorBoundaryProps {
  readonly contentMd: string;
  readonly children: ReactNode;
}

interface DocumentErrorBoundaryState {
  error: Error | null;
}

/**
 * 文档内容级错误边界：单篇文档渲染抛错时降级为源码视图，
 * 不再冒泡到 App 级边界导致整个工作区白屏死循环。
 */
export class DocumentErrorBoundary extends Component<
  DocumentErrorBoundaryProps,
  DocumentErrorBoundaryState
> {
  override state: DocumentErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): DocumentErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[clipopo] document render failed', error, info.componentStack);
  }

  private handleRetry(): void {
    this.setState({ error: null });
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (error) {
      return (
        <div className="prose-doc-error" role="alert">
          <div className="prose-doc-error-title">内容渲染出错</div>
          <div className="prose-doc-error-message">{error.message || '未知错误'}</div>
          <button type="button" className="pill-btn" onClick={() => this.handleRetry()}>
            重试渲染
          </button>
          <details className="prose-doc-error-source">
            <summary>查看 Markdown 源码</summary>
            <pre>{this.props.contentMd}</pre>
          </details>
        </div>
      );
    }
    return this.props.children;
  }
}
