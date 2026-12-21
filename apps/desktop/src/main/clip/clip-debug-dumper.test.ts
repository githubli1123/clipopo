import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadDesktopEnv, resolveDebugDumpEnabled } from '../env.js';
import { createClipDebugDumper } from './clip-debug-dumper.js';

function createSpyLogger(): {
  readonly logger: LoggerPort;
  readonly info: ReturnType<typeof vi.fn>;
  readonly warn: ReturnType<typeof vi.fn>;
} {
  const noop = (): void => {};
  const info = vi.fn();
  const warn = vi.fn();
  const logger: LoggerPort = {
    debug: noop,
    info,
    warn,
    error: noop,
    fatal: noop,
    child: () => logger,
  };
  return { logger, info, warn };
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('clip-debug-dumper & env switch', () => {
  it('defaults debug dump ON in dev and OFF when packaged, honoring env overrides', () => {
    expect(resolveDebugDumpEnabled(undefined, false)).toBe(true);
    expect(resolveDebugDumpEnabled(undefined, true)).toBe(false);
    expect(resolveDebugDumpEnabled(false, false)).toBe(false);
    expect(resolveDebugDumpEnabled(true, true)).toBe(true);

    expect(loadDesktopEnv({}).debugDumpClip).toBeUndefined();
    expect(loadDesktopEnv({ CLIPOPO_DEBUG_DUMP_CLIP: '0' }).debugDumpClip).toBe(false);
    expect(loadDesktopEnv({ CLIPOPO_DEBUG_DUMP_CLIP: 'false' }).debugDumpClip).toBe(false);
    expect(loadDesktopEnv({ CLIPOPO_DEBUG_DUMP_CLIP: '1' }).debugDumpClip).toBe(true);
    expect(loadDesktopEnv({ CLIPOPO_DEBUG_DUMP_CLIP: 'TRUE' }).debugDumpClip).toBe(true);
  });

  it('writes captured.html, debug-report.json, output.md, page.png and prunes oldest dumps', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'clipopo-dump-'));
    tempDirs.push(rootDir);
    const { logger, info } = createSpyLogger();

    let tick = 0;
    const dumper = createClipDebugDumper({
      rootDir,
      logger,
      maxKeep: 2,
      now: () => new Date(Date.UTC(2026, 11, 21, 8, 0, tick++, 0)),
    });

    const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
    const dir1 = await dumper.dump({
      inputUrl: 'https://mp.weixin.qq.com/s/test-1',
      capturedAt: '2026-12-21T08:00:00.000Z',
      finalUrl: 'https://mp.weixin.qq.com/s/test-1',
      captureProfile: 'desktop',
      html: '<!doctype html><html><body><p>Hello</p></body></html>',
      screenshotPng: png,
      metaHints: { title: 'Test 1' },
      mediaHints: [{ kind: 'image', url: 'https://img.example.com/1.png' }],
      cleanSource: 'cloud',
      cleanResult: {
        status: 'ok',
        markdown: 'Hello ![img](https://img.example.com/1.png)',
        doc: { title: 'Test 1' },
        media: [
          {
            id: 'm1',
            kind: 'image',
            sourceUrl: 'https://img.example.com/1.png',
            status: 'pending',
          },
        ],
        rule: 'weixin',
        wordCount: 5,
        diagnostics: { strategy: 'site_spec' },
      },
      mediaManifest: [
        {
          id: 'm1',
          kind: 'image',
          sourceUrl: 'https://img.example.com/1.png',
          blobHash: 'a'.repeat(64),
          status: 'local',
        },
        {
          id: 'm2',
          kind: 'image',
          sourceUrl: 'https://img.example.com/2.png',
          status: 'failed',
        },
      ],
      outputMarkdown: `Hello ![img](blob://${'a'.repeat(64)})`,
      documentId: 'doc-12345678',
    });

    expect(dir1).not.toBeNull();
    if (!dir1) return;

    expect(readFileSync(join(dir1, 'captured.html'), 'utf8')).toContain('<p>Hello</p>');
    expect(readFileSync(join(dir1, 'output.md'), 'utf8')).toContain(`blob://${'a'.repeat(64)}`);
    expect(new Uint8Array(readFileSync(join(dir1, 'page.png')))).toEqual(png);

    const report = JSON.parse(readFileSync(join(dir1, 'debug-report.json'), 'utf8')) as {
      cleanSource: string;
      hasScreenshot: boolean;
      clean: { status: string; rule: string; markdown?: string };
      mediaSummary: { total: number; local: number; failed: number };
    };
    expect(report.cleanSource).toBe('cloud');
    expect(report.hasScreenshot).toBe(true);
    expect(report.clean.status).toBe('ok');
    expect(report.clean.rule).toBe('weixin');
    expect(report.clean.markdown).toBeUndefined();
    expect(report.mediaSummary).toEqual({
      total: 2,
      local: 1,
      failed: 1,
      pending: 0,
      remoteOnly: 0,
    });
    expect(info).toHaveBeenCalledWith(
      'clip debug dump saved',
      expect.objectContaining({ dumpDir: dir1, cleanSource: 'cloud', mediaFailed: 1 }),
    );

    // Dump 2 (failure case without output.md or screenshot) and Dump 3 trigger retention prune of Dump 1
    const dir2 = await dumper.dump({
      inputUrl: 'https://example.com/fail',
      capturedAt: '2026-12-21T08:00:01.000Z',
      finalUrl: 'https://example.com/fail',
      html: '<html><body>empty</body></html>',
      cleanSource: 'local',
      cleanResult: { status: 'no_rule', domain: 'example.com', message: 'Empty content' },
      error: { code: 'INVALID_INPUT', message: 'Empty content' },
    });
    expect(dir2).not.toBeNull();
    if (dir2) {
      expect(existsSync(join(dir2, 'output.md'))).toBe(false);
      expect(existsSync(join(dir2, 'page.png'))).toBe(false);
    }

    const dir3 = await dumper.dump({
      inputUrl: 'https://example.com/ok-3',
      capturedAt: '2026-12-21T08:00:02.000Z',
      finalUrl: 'https://example.com/ok-3',
      html: '<html><body>3</body></html>',
    });
    expect(dir3).not.toBeNull();

    const remaining = readdirSync(rootDir);
    expect(remaining).toHaveLength(2);
    expect(existsSync(dir1)).toBe(false);
  });
});
