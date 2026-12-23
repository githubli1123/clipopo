import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { getChildProcessBaseEnv } from '../env.js';

export const DEFAULT_MAX_PROCESS_OUTPUT_BYTES = 2 * 1024 * 1024;

export interface ProcessRunOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly maxOutputBytes?: number;
  readonly onStdoutLine?: (line: string) => void;
  readonly onStderrLine?: (line: string) => void;
}

export interface ProcessRunResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly aborted: boolean;
  readonly timedOut: boolean;
}

export function killProcessTree(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => undefined);
      killer.unref();
    } catch {
      // Ignore taskkill failures when process already exited
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Ignore already exited process
    }
  }
}

export function runProcess(options: ProcessRunOptions): Promise<ProcessRunResult> {
  const maxBytes = options.maxOutputBytes ?? DEFAULT_MAX_PROCESS_OUTPUT_BYTES;
  const baseEnv = getChildProcessBaseEnv();
  const env = options.env ? { ...baseEnv, ...options.env } : baseEnv;

  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({ exitCode: null, stdout: '', stderr: '', aborted: true, timedOut: false });
      return;
    }

    let settled = false;
    let aborted = false;
    let timedOut = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutLineBuf = '';
    let stderrLineBuf = '';
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    let timer: NodeJS.Timeout | null = null;

    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const cleanup = (): void => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      options.signal?.removeEventListener('abort', onAbort);
    };

    const finish = (exitCode: number | null, fallbackStderr?: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (options.onStdoutLine) {
        stdoutLineBuf += stdoutDecoder.end();
        if (stdoutLineBuf) {
          options.onStdoutLine(stdoutLineBuf);
          stdoutLineBuf = '';
        }
      }
      if (options.onStderrLine) {
        stderrLineBuf += stderrDecoder.end();
        if (stderrLineBuf) {
          options.onStderrLine(stderrLineBuf);
          stderrLineBuf = '';
        }
      }
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8') || fallbackStderr || '';
      resolve({ exitCode, stdout, stderr, aborted, timedOut });
    };

    const onAbort = (): void => {
      aborted = true;
      if (child.pid !== undefined) {
        killProcessTree(child.pid);
      }
    };

    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        if (child.pid !== undefined) {
          killProcessTree(child.pid);
        }
      }, options.timeoutMs);
      timer.unref();
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes < maxBytes) {
        const slice =
          stdoutBytes + chunk.byteLength > maxBytes
            ? chunk.subarray(0, maxBytes - stdoutBytes)
            : chunk;
        stdoutBytes += slice.byteLength;
        stdoutChunks.push(slice);
      }
      if (options.onStdoutLine) {
        stdoutLineBuf += stdoutDecoder.write(chunk);
        const lines = stdoutLineBuf.split(/\r?\n/);
        stdoutLineBuf = lines.pop() ?? '';
        for (const line of lines) {
          if (line.length > 0) {
            options.onStdoutLine(line);
          }
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes < maxBytes) {
        const slice =
          stderrBytes + chunk.byteLength > maxBytes
            ? chunk.subarray(0, maxBytes - stderrBytes)
            : chunk;
        stderrBytes += slice.byteLength;
        stderrChunks.push(slice);
      }
      if (options.onStderrLine) {
        stderrLineBuf += stderrDecoder.write(chunk);
        const lines = stderrLineBuf.split(/\r?\n/);
        stderrLineBuf = lines.pop() ?? '';
        for (const line of lines) {
          if (line.length > 0) {
            options.onStderrLine(line);
          }
        }
      }
    });

    child.once('error', (error: Error) => {
      finish(null, error.message);
    });

    child.once('close', (code) => {
      finish(code);
    });
  });
}
