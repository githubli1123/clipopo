import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFileLogger } from './logger.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'clipopo-log-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('createFileLogger', () => {
  it('writes sanitized JSONL entries with redaction and truncation', () => {
    const logDir = createTempDir();
    const logger = createFileLogger({ logDir, scope: 'test-scope' }).child({
      traceId: 'trace-abc',
    });

    logger.info('auth check', {
      password: 'top-secret-password',
      token: '0123456789abcdef9999',
      note: 'a'.repeat(600),
    });

    const content = readFileSync(join(logDir, 'clipopo.log'), 'utf8').trim();
    const parsed = JSON.parse(content) as Record<string, unknown>;
    expect(parsed['level']).toBe('info');
    expect(parsed['scope']).toBe('test-scope');

    const ctx = parsed['ctx'] as Record<string, unknown>;
    expect(ctx['traceId']).toBe('trace-abc');
    expect(ctx['password']).toBe('[REDACTED]');
    expect(ctx['token']).toBe('[REDACTED:len=20,tail=9999]');
    expect(String(ctx['note'])).toContain('...[truncated,len=600]');
  });

  it('rotates log files up to maxFiles when exceeding maxBytes', () => {
    const logDir = createTempDir();
    const logger = createFileLogger({
      logDir,
      scope: 'rotate-test',
      maxBytes: 120,
      maxFiles: 2,
    });

    for (let i = 0; i < 6; i += 1) {
      logger.info(`entry-${String(i)}`, { payload: 'x'.repeat(60) });
    }

    const files = readdirSync(logDir).sort();
    expect(files).toEqual(['clipopo.1.log', 'clipopo.2.log', 'clipopo.log']);
  });
});
