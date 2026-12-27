import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort, ToolchainResolverPort } from '@clipopo/core';
import { ok } from '@clipopo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessRunOptions, ProcessRunResult } from './process-runner.js';
import { buildVideoFormatSelector, YtDlpService } from './ytdlp-service.js';

function createNoopLogger(): LoggerPort {
  const logger: LoggerPort = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    fatal: () => undefined,
    child: () => logger,
  };
  return logger;
}

describe('YtDlpService', () => {
  let rootDir = '';

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'clipopo-ytdlp-test-'));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it('passes explicit ignore-config, ffmpeg-location, js-runtimes, referer, proxy, and parses metadata', async () => {
    let captured: ProcessRunOptions | null = null;
    const run = vi.fn<(opts: ProcessRunOptions) => Promise<ProcessRunResult>>((opts) => {
      captured = opts;
      return Promise.resolve({
        exitCode: 0,
        stdout: JSON.stringify({
          id: '1255049710',
          title: 'Skydive Hero',
          uploader: 'OpenAI',
          duration: 140,
          thumbnail: 'https://i.vimeocdn.com/thumb.jpg',
          filesize_approx: 42000000,
          width: 1920,
          height: 1080,
        }),
        stderr: '',
        aborted: false,
        timedOut: false,
      });
    });

    const toolchain: ToolchainResolverPort = {
      resolveToolPath: vi.fn((tool) => {
        if (tool === 'yt-dlp') return Promise.resolve(ok(join('tools', 'bin', 'yt-dlp.exe')));
        if (tool === 'ffmpeg') return Promise.resolve(ok(join('tools', 'bin', 'ffmpeg.exe')));
        if (tool === 'js-runtime') return Promise.resolve(ok(join('tools', 'bin', 'deno.exe')));
        return Promise.resolve(ok(join('tools', 'bin', 'ffprobe.exe')));
      }),
      isToolReady: () => Promise.resolve(true),
      probeTool: (tool) => Promise.resolve({ tool, ready: true, source: 'bundled' }),
    };

    const service = new YtDlpService({
      toolchain,
      logger: createNoopLogger(),
      run,
      tempDir: rootDir,
    });
    const res = await service.dumpMetadata(
      'https://player.vimeo.com/video/1255049710?h=7dc4f241f3',
      {
        refererUrl: 'https://openai.com/',
        proxyUrl: 'http://127.0.0.1:7890',
      },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toMatchObject({
      id: '1255049710',
      title: 'Skydive Hero',
      uploader: 'OpenAI',
      durationSec: 140,
      width: 1920,
      height: 1080,
    });

    const opts = captured as unknown as ProcessRunOptions;
    expect(opts.args).toContain('--ignore-config');
    expect(opts.args).toContain('--ffmpeg-location');
    expect(opts.args).toContain(join('tools', 'bin'));
    expect(opts.args).toContain('--js-runtimes');
    expect(opts.args).toContain('deno:' + join('tools', 'bin', 'deno.exe'));
    expect(opts.args).toContain('--referer');
    expect(opts.args).toContain('https://openai.com/');
    expect(opts.args).toContain('--proxy');
    expect(opts.args).toContain('http://127.0.0.1:7890');
  });

  it('downloads and parses subtitle files and cleans up temp artifacts', async () => {
    const run = vi.fn<(opts: ProcessRunOptions) => Promise<ProcessRunResult>>(async () => {
      await writeFile(
        join(rootDir, 'task-9.zh-Hans.vtt'),
        'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n你好世界\n',
        'utf8',
      );
      return { exitCode: 0, stdout: '', stderr: '', aborted: false, timedOut: false };
    });

    const toolchain: ToolchainResolverPort = {
      resolveToolPath: () => Promise.resolve(ok('yt-dlp')),
      isToolReady: () => Promise.resolve(true),
      probeTool: (tool) => Promise.resolve({ tool, ready: true, source: 'path' }),
    };

    const service = new YtDlpService({
      toolchain,
      logger: createNoopLogger(),
      run,
      tempDir: rootDir,
    });
    const res = await service.downloadSubtitles(
      'https://www.youtube.com/watch?v=abc',
      rootDir,
      'task-9',
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toEqual({
      language: 'zh-Hans',
      segments: [{ startSec: 1, endSec: 3, text: '你好世界' }],
    });
  });

  it('builds H.264-preferred format selectors per quality cap', () => {
    expect(buildVideoFormatSelector('720p')).toContain('height<=720');
    expect(buildVideoFormatSelector('1080p')).toContain('height<=1080');
    expect(buildVideoFormatSelector('1080p')).toContain('vcodec^=avc1');
    expect(buildVideoFormatSelector('best')).not.toContain('height<=');
  });

  it('uses --print-to-file to avoid stdout truncation and cleans temp files on failure', async () => {
    const finalFile = join(rootDir, 'task-ok.mp4');
    const runOk = vi.fn<(opts: ProcessRunOptions) => Promise<ProcessRunResult>>(async (opts) => {
      const idx = opts.args.indexOf('--print-to-file');
      expect(idx).toBeGreaterThan(-1);
      const recordPath = opts.args[idx + 2] ?? '';
      await writeFile(finalFile, 'mp4', 'utf8');
      await writeFile(recordPath, `${finalFile}\n`, 'utf8');
      return {
        exitCode: 0,
        stdout: 'progress noise\n',
        stderr: '',
        aborted: false,
        timedOut: false,
      };
    });

    const toolchain: ToolchainResolverPort = {
      resolveToolPath: () => Promise.resolve(ok('yt-dlp')),
      isToolReady: () => Promise.resolve(true),
      probeTool: (tool) => Promise.resolve({ tool, ready: true, source: 'path' }),
    };

    const okService = new YtDlpService({
      toolchain,
      logger: createNoopLogger(),
      run: runOk,
      tempDir: rootDir,
    });
    const okRes = await okService.downloadVideo(
      'https://www.youtube.com/watch?v=ok1',
      rootDir,
      'task-ok',
      '1080p',
    );
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.value).toBe(finalFile);
    }
    expect(existsSync(join(rootDir, 'task-ok.filepath.txt'))).toBe(false);

    await writeFile(join(rootDir, 'task-fail.mp4.part'), 'partial', 'utf8');
    await writeFile(join(rootDir, 'task-fail.ytdl'), 'meta', 'utf8');
    const runFail = vi.fn<(opts: ProcessRunOptions) => Promise<ProcessRunResult>>(() =>
      Promise.resolve({ exitCode: 1, stdout: '', stderr: 'boom', aborted: false, timedOut: false }),
    );
    const failService = new YtDlpService({
      toolchain,
      logger: createNoopLogger(),
      run: runFail,
      tempDir: rootDir,
    });
    const failRes = await failService.downloadVideo(
      'https://www.youtube.com/watch?v=fail1',
      rootDir,
      'task-fail',
      '720p',
    );
    expect(failRes.ok).toBe(false);
    expect(existsSync(join(rootDir, 'task-fail.mp4.part'))).toBe(false);
    expect(existsSync(join(rootDir, 'task-fail.ytdl'))).toBe(false);
    expect(existsSync(join(rootDir, 'task-fail.filepath.txt'))).toBe(false);
  });

  it('blocks private/internal URLs across all yt-dlp entry points', async () => {
    const run = vi.fn<(opts: ProcessRunOptions) => Promise<ProcessRunResult>>();
    const toolchain: ToolchainResolverPort = {
      resolveToolPath: () => Promise.resolve(ok('yt-dlp')),
      isToolReady: () => Promise.resolve(true),
      probeTool: (tool) => Promise.resolve({ tool, ready: true, source: 'path' }),
    };
    const service = new YtDlpService({
      toolchain,
      logger: createNoopLogger(),
      run,
      tempDir: rootDir,
    });

    const targets = [
      'http://127.0.0.1:8080/secret',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/internal.mp4',
    ];
    for (const target of targets) {
      expect((await service.dumpMetadata(target)).ok).toBe(false);
      expect((await service.downloadSubtitles(target, rootDir, 't')).ok).toBe(false);
      expect((await service.downloadVideo(target, rootDir, 't', '720p')).ok).toBe(false);
      expect((await service.downloadAudio(target, rootDir, 't')).ok).toBe(false);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('passes --max-filesize when maxFilesizeBytes is provided', async () => {
    const finalFile = join(rootDir, 'cap.mp4');
    let capturedArgs: readonly string[] = [];
    const run = vi.fn<(opts: ProcessRunOptions) => Promise<ProcessRunResult>>(async (opts) => {
      capturedArgs = opts.args;
      const idx = opts.args.indexOf('--print-to-file');
      const recordPath = opts.args[idx + 2] ?? '';
      await writeFile(finalFile, 'ok', 'utf8');
      await writeFile(recordPath, `${finalFile}\n`, 'utf8');
      return { exitCode: 0, stdout: '', stderr: '', aborted: false, timedOut: false };
    });
    const toolchain: ToolchainResolverPort = {
      resolveToolPath: () => Promise.resolve(ok('yt-dlp')),
      isToolReady: () => Promise.resolve(true),
      probeTool: (tool) => Promise.resolve({ tool, ready: true, source: 'path' }),
    };
    const service = new YtDlpService({
      toolchain,
      logger: createNoopLogger(),
      run,
      tempDir: rootDir,
    });
    const res = await service.downloadVideo(
      'https://www.youtube.com/watch?v=cap1',
      rootDir,
      'cap',
      '1080p',
      { maxFilesizeBytes: 500 * 1024 * 1024 },
    );
    expect(res.ok).toBe(true);
    const maxIdx = capturedArgs.indexOf('--max-filesize');
    expect(maxIdx).toBeGreaterThan(-1);
    expect(capturedArgs[maxIdx + 1]).toBe(String(500 * 1024 * 1024));
  });
});
