import type { ClientErrorReport } from '../../shared/ipc.js';
import { describe, expect, it, vi } from 'vitest';
import { createClientErrorReporter } from './reportClientError.js';

const SAMPLE_REPORT: ClientErrorReport = {
  source: 'window-error',
  message: 'boom',
};

describe('createClientErrorReporter', () => {
  it('throttles reports above 20 per minute and resumes after the window elapses', () => {
    let clockMs = 1_000;
    const send = vi.fn(() => Promise.resolve({ accepted: true }));
    const report = createClientErrorReporter({
      send,
      maxPerWindow: 20,
      windowMs: 60_000,
      now: () => clockMs,
    });

    for (let i = 0; i < 25; i += 1) {
      report(SAMPLE_REPORT);
    }
    expect(send).toHaveBeenCalledTimes(20);

    clockMs += 60_001;
    report(SAMPLE_REPORT);
    expect(send).toHaveBeenCalledTimes(21);
  });

  it('swallows rejected IPC calls to prevent unhandledrejection reporting loops', async () => {
    const send = vi.fn(() => Promise.reject(new Error('ipc channel dead')));
    const report = createClientErrorReporter({ send });

    expect(() => report(SAMPLE_REPORT)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(send).toHaveBeenCalledTimes(1);
  });
});
