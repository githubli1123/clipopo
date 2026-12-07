import { Component, type ErrorInfo, type JSX, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  readonly children: ReactNode;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly message: string | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public override state: ErrorBoundaryState = {
    hasError: false,
    message: null,
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'Unexpected UI error',
    };
  }

  public override componentDidCatch(error: Error, info: ErrorInfo): void {
    if (window.clipopoBridge) {
      void window.clipopoBridge.reportClientError({
        source: 'error-boundary',
        message: error.message || 'Unexpected UI error',
        stack: error.stack,
        componentStack: info.componentStack ?? undefined,
      });
    }
  }

  public override render(): ReactNode | JSX.Element {
    if (this.state.hasError) {
      return (
        <main style={{ fontFamily: 'system-ui, sans-serif', padding: '2rem', lineHeight: 1.6 }}>
          <h1>Something went wrong</h1>
          <p role="alert">{this.state.message ?? 'Unexpected error'}</p>
          <button
            type="button"
            onClick={() => {
              window.location.reload();
            }}
          >
            Reload Window
          </button>
        </main>
      );
    }

    return this.props.children;
  }
}
