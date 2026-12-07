import { useEffect } from 'react';

export function useGlobalErrorReporter(): void {
  useEffect(() => {
    function handleWindowError(event: ErrorEvent): void {
      if (!window.clipopoBridge) {
        return;
      }
      const errStack = event.error instanceof Error ? event.error.stack : undefined;
      void window.clipopoBridge.reportClientError({
        source: 'window-error',
        message: event.message || 'Unhandled window error',
        stack: errStack,
      });
    }

    function handleUnhandledRejection(event: PromiseRejectionEvent): void {
      if (!window.clipopoBridge) {
        return;
      }
      const reason: unknown = event.reason;
      const message = reason instanceof Error ? reason.message : String(reason);
      const stack = reason instanceof Error ? reason.stack : undefined;
      void window.clipopoBridge.reportClientError({
        source: 'unhandled-rejection',
        message: message || 'Unhandled promise rejection',
        stack,
      });
    }

    window.addEventListener('error', handleWindowError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);

    return () => {
      window.removeEventListener('error', handleWindowError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    };
  }, []);
}
