import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { LogContext, LoggerPort, LogLevel } from '@clipopo/core';
import { sanitizeLogFields } from '@clipopo/shared';

export interface FileLoggerOptions {
  readonly logDir: string;
  readonly scope: string;
  readonly maxBytes?: number;
  readonly maxFiles?: number;
  readonly enableConsole?: boolean;
}

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_FILES = 5;
const LOG_FILENAME = 'clipopo.log';

function rotateIfNeeded(logDir: string, maxBytes: number, maxFiles: number): void {
  const activePath = join(logDir, LOG_FILENAME);
  if (!existsSync(activePath)) {
    return;
  }

  const size = statSync(activePath).size;
  if (size < maxBytes) {
    return;
  }

  const oldestPath = join(logDir, `clipopo.${String(maxFiles)}.log`);
  if (existsSync(oldestPath)) {
    unlinkSync(oldestPath);
  }

  for (let index = maxFiles - 1; index >= 1; index -= 1) {
    const src = join(logDir, `clipopo.${String(index)}.log`);
    const dst = join(logDir, `clipopo.${String(index + 1)}.log`);
    if (existsSync(src)) {
      renameSync(src, dst);
    }
  }

  renameSync(activePath, join(logDir, 'clipopo.1.log'));
}

function writeConsole(level: LogLevel, line: string): void {
  if (level === 'error' || level === 'fatal') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.info(line);
  }
}

export function createFileLogger(
  options: FileLoggerOptions,
  baseBindings: LogContext = {},
): LoggerPort {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const enableConsole = options.enableConsole ?? false;

  function emit(level: LogLevel, message: string, context?: LogContext): void {
    const merged = { ...baseBindings, ...context };
    const sanitizedContext = Object.keys(merged).length > 0 ? sanitizeLogFields(merged) : undefined;
    const entry: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level,
      scope: options.scope,
      msg: sanitizeLogFields(message),
    };
    if (sanitizedContext !== undefined) {
      entry['ctx'] = sanitizedContext;
    }

    const line = JSON.stringify(entry);
    if (enableConsole) {
      writeConsole(level, line);
    }

    try {
      mkdirSync(options.logDir, { recursive: true });
      rotateIfNeeded(options.logDir, maxBytes, maxFiles);
      appendFileSync(join(options.logDir, LOG_FILENAME), `${line}\n`, 'utf8');
    } catch (diskError: unknown) {
      if (enableConsole) {
        console.error('[clipopo/logger] failed to write log file', diskError);
      }
    }
  }

  return {
    debug: (message, context) => emit('debug', message, context),
    info: (message, context) => emit('info', message, context),
    warn: (message, context) => emit('warn', message, context),
    error: (message, context) => emit('error', message, context),
    fatal: (message, context) => emit('fatal', message, context),
    child: (bindings) => createFileLogger(options, { ...baseBindings, ...bindings }),
  };
}
