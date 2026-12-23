import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import type { LoggerPort, ToolchainResolverPort } from '@clipopo/core';
import {
  createAppError,
  err,
  ok,
  type AppError,
  type Result,
  type VideoQualityCap,
  type VideoTranscriptSegment,
} from '@clipopo/shared';
import { isSafeExternalUrl } from '../clip/capturer-security.js';
import { runProcess } from './process-runner.js';
import { parseSubtitleContent } from './subtitle-parser.js';
import { cleanupTempFilesByPrefix } from './video-temp-cleanup.js';
import {
  buildVideoFormatSelector,
  detectJsRuntimeName,
  parseMetadataJson,
  resolveDownloadedFilePath,
} from './ytdlp-helpers.js';
import { formatYtDlpError } from './ytdlp-progress.js';

export { buildVideoFormatSelector };

export interface YtDlpVideoMeta {
  readonly id: string;
  readonly title: string;
  readonly uploader?: string;
  readonly durationSec?: number;
  readonly thumbnailUrl?: string;
  readonly filesizeApprox?: number;
  readonly width?: number;
  readonly height?: number;
  readonly webpageUrl?: string;
}

export interface YtDlpRequestOptions {
  readonly refererUrl?: string;
  readonly userAgent?: string;
  readonly netscapeCookies?: string | null;
  readonly proxyUrl?: string;
  readonly maxFilesizeBytes?: number;
  readonly signal?: AbortSignal;
  readonly onProgressLine?: (line: string) => void;
}

export interface YtDlpServiceDeps {
  readonly toolchain: ToolchainResolverPort;
  readonly logger: LoggerPort;
  readonly run?: typeof runProcess;
  readonly tempDir?: string;
}

export class YtDlpService {
  private readonly run: typeof runProcess;
  private readonly tempDir: string;

  constructor(private readonly deps: YtDlpServiceDeps) {
    this.run = deps.run ?? runProcess;
    this.tempDir = deps.tempDir ?? join(tmpdir(), 'clipopo-ytdlp');
  }

  private async withBaseArgs<T>(
    opts: YtDlpRequestOptions,
    fn: (binPath: string, baseArgs: string[]) => Promise<Result<T, AppError>>,
  ): Promise<Result<T, AppError>> {
    const binRes = await this.deps.toolchain.resolveToolPath('yt-dlp');
    if (!binRes.ok) {
      return binRes;
    }

    const args = [
      '--ignore-config',
      '--no-playlist',
      '--no-warnings',
      '--encoding',
      'utf-8',
      '--retries',
      '3',
      '--fragment-retries',
      '3',
    ];

    const ffmpegRes = await this.deps.toolchain.resolveToolPath('ffmpeg');
    if (ffmpegRes.ok) {
      args.push('--ffmpeg-location', dirname(ffmpegRes.value));
    }
    const jsRes = await this.deps.toolchain.resolveToolPath('js-runtime');
    if (jsRes.ok) {
      args.push('--js-runtimes', `${detectJsRuntimeName(jsRes.value)}:${jsRes.value}`);
    }
    if (opts.refererUrl?.trim()) {
      args.push('--referer', opts.refererUrl.trim());
    }
    if (opts.userAgent?.trim()) {
      args.push('--user-agent', opts.userAgent.trim());
    }
    if (opts.proxyUrl?.trim()) {
      args.push('--proxy', opts.proxyUrl.trim());
    }

    let cookieFilePath: string | null = null;
    try {
      if (opts.netscapeCookies?.trim()) {
        await mkdir(this.tempDir, { recursive: true });
        cookieFilePath = join(this.tempDir, `cookies-${randomUUID()}.txt`);
        await writeFile(cookieFilePath, opts.netscapeCookies, { encoding: 'utf8', mode: 0o600 });
        args.push('--cookies', cookieFilePath);
      }
      return await fn(binRes.value, args);
    } finally {
      if (cookieFilePath) {
        await rm(cookieFilePath, { force: true }).catch(() => undefined);
      }
    }
  }

  dumpMetadata(
    url: string,
    opts: YtDlpRequestOptions = {},
  ): Promise<Result<YtDlpVideoMeta, AppError>> {
    if (!isSafeExternalUrl(url)) {
      return Promise.resolve(
        err(createAppError('INVALID_INPUT', 'Blocked unsafe video URL', { retryable: false })),
      );
    }
    return this.withBaseArgs(opts, async (binPath, baseArgs) => {
      const res = await this.run({
        command: binPath,
        args: [...baseArgs, '--dump-single-json', '--skip-download', url],
        timeoutMs: 90_000,
        maxOutputBytes: 16 * 1024 * 1024,
        signal: opts.signal,
        onStderrLine: opts.onProgressLine,
      });
      if (res.aborted) {
        return err(createAppError('FORBIDDEN', '视频元数据获取已取消', { retryable: true }));
      }
      if (res.timedOut || res.exitCode !== 0 || !res.stdout.trim()) {
        return err(
          createAppError('INTERNAL_ERROR', formatYtDlpError(res.stderr, '视频元数据获取'), {
            retryable: false,
          }),
        );
      }
      const meta = parseMetadataJson(res.stdout);
      if (!meta) {
        return err(
          createAppError('INTERNAL_ERROR', 'Failed to parse yt-dlp metadata JSON', {
            retryable: false,
          }),
        );
      }
      return ok(meta);
    });
  }

  downloadSubtitles(
    url: string,
    outDir: string,
    taskId: string,
    opts: YtDlpRequestOptions & { readonly langs?: readonly string[] } = {},
  ): Promise<
    Result<
      { readonly language: string; readonly segments: readonly VideoTranscriptSegment[] } | null,
      AppError
    >
  > {
    if (!isSafeExternalUrl(url)) {
      return Promise.resolve(
        err(createAppError('INVALID_INPUT', 'Blocked unsafe video URL', { retryable: false })),
      );
    }
    return this.withBaseArgs(opts, async (binPath, baseArgs) => {
      await mkdir(outDir, { recursive: true });
      const langs = (
        opts.langs && opts.langs.length > 0 ? opts.langs : ['zh-Hans', 'zh', 'en']
      ).join(',');
      const res = await this.run({
        command: binPath,
        args: [
          ...baseArgs,
          '--skip-download',
          '--write-subs',
          '--write-auto-subs',
          '--sub-langs',
          langs,
          '--sub-format',
          'vtt/srt/json3/best',
          '--output',
          join(outDir, `${taskId}.%(ext)s`),
          url,
        ],
        timeoutMs: 90_000,
        signal: opts.signal,
        onStderrLine: opts.onProgressLine,
      });
      if (res.aborted) {
        await cleanupTempFilesByPrefix(outDir, taskId);
        return err(createAppError('FORBIDDEN', '字幕下载已取消', { retryable: true }));
      }

      const prefix = `${taskId}.`;
      const entries = await readdir(outDir).catch(() => []);
      const matched = entries.filter(
        (name) => name.startsWith(prefix) && /\.(vtt|srt|json3|json)$/i.test(name),
      );
      try {
        if (matched.length === 0) {
          return ok(null);
        }
        const preferred =
          matched.find((n) => /\.zh/i.test(n)) ??
          matched.find((n) => /\.en/i.test(n)) ??
          matched[0];
        if (!preferred) return ok(null);
        const content = await readFile(join(outDir, preferred), 'utf8');
        const ext = extname(preferred);
        const segments = parseSubtitleContent(content, ext);
        if (segments.length === 0) {
          return ok(null);
        }
        const parts = preferred.slice(prefix.length).split('.');
        const language = parts.length >= 2 ? (parts[0] ?? 'auto') : 'auto';
        return ok({ language, segments });
      } finally {
        await Promise.all(
          matched.map((name) => rm(join(outDir, name), { force: true }).catch(() => undefined)),
        );
      }
    });
  }

  downloadVideo(
    url: string,
    outDir: string,
    taskId: string,
    qualityCap: VideoQualityCap,
    opts: YtDlpRequestOptions = {},
  ): Promise<Result<string, AppError>> {
    return this.runMediaDownload(
      url,
      outDir,
      taskId,
      [
        '-f',
        buildVideoFormatSelector(qualityCap),
        '--merge-output-format',
        'mp4',
        '--output',
        join(outDir, `${taskId}.%(ext)s`),
      ],
      opts,
      '视频下载',
    );
  }

  downloadAudio(
    url: string,
    outDir: string,
    taskId: string,
    opts: YtDlpRequestOptions = {},
  ): Promise<Result<string, AppError>> {
    return this.runMediaDownload(
      url,
      outDir,
      taskId,
      [
        '-f',
        'bestaudio[ext=m4a]/bestaudio/best',
        '--extract-audio',
        '--audio-format',
        'mp3',
        '--audio-quality',
        '64K',
        '--output',
        join(outDir, `${taskId}.%(ext)s`),
      ],
      opts,
      '音频提取下载',
    );
  }

  private runMediaDownload(
    url: string,
    outDir: string,
    taskId: string,
    formatArgs: readonly string[],
    opts: YtDlpRequestOptions,
    label: string,
  ): Promise<Result<string, AppError>> {
    if (!isSafeExternalUrl(url)) {
      return Promise.resolve(
        err(createAppError('INVALID_INPUT', 'Blocked unsafe video URL', { retryable: false })),
      );
    }
    return this.withBaseArgs(opts, async (binPath, baseArgs) => {
      await mkdir(outDir, { recursive: true });
      const filepathRecord = join(outDir, `${taskId}.filepath.txt`);
      const maxSizeArgs =
        opts.maxFilesizeBytes !== undefined && opts.maxFilesizeBytes > 0
          ? ['--max-filesize', String(Math.floor(opts.maxFilesizeBytes))]
          : [];
      try {
        const res = await this.run({
          command: binPath,
          args: [
            ...baseArgs,
            '--newline',
            ...maxSizeArgs,
            ...formatArgs,
            '--print-to-file',
            'after_move:filepath',
            filepathRecord,
            '--no-simulate',
            url,
          ],
          timeoutMs: 30 * 60_000,
          signal: opts.signal,
          onStdoutLine: opts.onProgressLine,
          onStderrLine: opts.onProgressLine,
        });
        if (res.aborted) {
          await cleanupTempFilesByPrefix(outDir, taskId);
          return err(createAppError('FORBIDDEN', `${label}已取消`, { retryable: true }));
        }
        const outputPath = await resolveDownloadedFilePath(filepathRecord, res.stdout);
        if (res.timedOut || res.exitCode !== 0 || !outputPath) {
          await cleanupTempFilesByPrefix(outDir, taskId);
          return err(
            createAppError('INTERNAL_ERROR', formatYtDlpError(res.stderr, label), {
              retryable: false,
            }),
          );
        }
        return ok(outputPath);
      } finally {
        await rm(filepathRecord, { force: true }).catch(() => undefined);
      }
    });
  }
}
