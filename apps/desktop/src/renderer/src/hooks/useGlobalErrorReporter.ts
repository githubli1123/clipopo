import { useEffect } from 'react';
import { reportClientErrorSafely } from '../reportClientError.js';

export function useGlobalErrorReporter(): void {
  useEffect(() => {
    function handleWindowError(event: ErrorEvent): void {
      const errStack = event.error instanceof Error ? event.error.stack : undefined;
      reportClientErrorSafely({
        source: 'window-error',
        message: event.message || 'Unhandled window error',
        stack: errStack,
      });
    }

    function handleUnhandledRejection(event: PromiseRejectionEvent): void {
      const reason: unknown = event.reason;
      const message = reason instanceof Error ? reason.message : String(reason);
      const stack = reason instanceof Error ? reason.stack : undefined;
      reportClientErrorSafely({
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
