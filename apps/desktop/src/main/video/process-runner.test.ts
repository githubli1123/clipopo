import { describe, expect, it } from 'vitest';
import { runProcess } from './process-runner.js';

describe('process-runner', () => {
  it('captures stdout and exit code from a child process', async () => {
    const res = await runProcess({
      command: process.execPath,
      args: ['-e', 'console.log("hello-video");'],
      timeoutMs: 5000,
    });
    expect(res.exitCode).toBe(0);
    expect(res.aborted).toBe(false);
    expect(res.timedOut).toBe(false);
    expect(res.stdout.trim()).toBe('hello-video');
  });

  it('streams stderr lines cleanly', async () => {
    const lines: string[] = [];
    const res = await runProcess({
      command: process.execPath,
      args: ['-e', 'console.error("line-1"); console.error("line-2");'],
      timeoutMs: 5000,
      onStderrLine: (line) => lines.push(line),
    });
    expect(res.exitCode).toBe(0);
    expect(lines).toEqual(['line-1', 'line-2']);
  });

  it('terminates on timeout and marks timedOut', async () => {
    const res = await runProcess({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 10000);'],
      timeoutMs: 150,
    });
    expect(res.timedOut).toBe(true);
    expect(res.aborted).toBe(false);
  });

  it('terminates on AbortSignal cancellation', async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120);
    try {
      const res = await runProcess({
        command: process.execPath,
        args: ['-e', 'setTimeout(() => {}, 10000);'],
        signal: controller.signal,
        timeoutMs: 5000,
      });
      expect(res.aborted).toBe(true);
    } finally {
      clearTimeout(timer);
    }
  });
});
