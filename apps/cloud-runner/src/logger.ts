import type { LogContext, LoggerPort, LogLevel } from '@clipopo/core';
import { sanitizeLogFields } from '@clipopo/shared';

function writeLog(level: LogLevel, line: string): void {
  if (level === 'error' || level === 'fatal') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.info(line);
  }
}

export function createCloudRunnerLogger(scope: string, baseBindings: LogContext = {}): LoggerPort {
  function emit(level: LogLevel, message: string, context?: LogContext): void {
    const merged = { ...baseBindings, ...context };
    const entry: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level,
      scope,
      msg: sanitizeLogFields(message),
    };
    if (Object.keys(merged).length > 0) {
      entry['ctx'] = sanitizeLogFields(merged);
    }
    writeLog(level, JSON.stringify(entry));
  }

  return {
    debug: (message, context) => emit('debug', message, context),
    info: (message, context) => emit('info', message, context),
    warn: (message, context) => emit('warn', message, context),
    error: (message, context) => emit('error', message, context),
    fatal: (message, context) => emit('fatal', message, context),
    child: (bindings) => createCloudRunnerLogger(scope, { ...baseBindings, ...bindings }),
  };
}
