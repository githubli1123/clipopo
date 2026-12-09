import type { ClientErrorReport } from '../../shared/ipc.js';

export interface ClientErrorReporterOptions {
  readonly send: (report: ClientErrorReport) => Promise<unknown>;
  readonly maxPerWindow?: number;
  readonly windowMs?: number;
  readonly now?: () => number;
}

export function createClientErrorReporter(
  options: ClientErrorReporterOptions,
): (report: ClientErrorReport) => void {
  const maxPerWindow = options.maxPerWindow ?? 20;
  const windowMs = options.windowMs ?? 60_000;
  const now = options.now ?? (() => Date.now());
  const timestamps: number[] = [];

  return (report: ClientErrorReport): void => {
    const currentMs = now();
    while (timestamps.length > 0 && currentMs - (timestamps[0] ?? 0) >= windowMs) {
      timestamps.shift();
    }

    if (timestamps.length >= maxPerWindow) {
      return;
    }

    timestamps.push(currentMs);
    try {
      void options.send(report).catch(() => undefined);
    } catch {
      // Never let error reporting throw synchronously
    }
  };
}

export const reportClientErrorSafely = createClientErrorReporter({
  send: async (report) => {
    if (!window.clipopoBridge) {
      return undefined;
    }
    return window.clipopoBridge.reportClientError(report);
  },
});
