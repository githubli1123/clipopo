import type { LoggerPort, ToolchainResolverPort } from '@clipopo/core';
import { createAppError, err, ok, type AppError, type Result } from '@clipopo/shared';
import { runProcess } from './process-runner.js';

export interface ProbedMediaInfo {
  readonly durationSec?: number;
  readonly width?: number;
  readonly height?: number;
  readonly hasVideo: boolean;
  readonly hasAudio: boolean;
  readonly formatName?: string;
}

interface RawFfprobeStream {
  readonly codec_type?: unknown;
  readonly width?: unknown;
  readonly height?: unknown;
}

interface RawFfprobeOutput {
  readonly streams?: readonly RawFfprobeStream[];
  readonly format?: {
    readonly duration?: unknown;
    readonly format_name?: unknown;
  };
}

export interface FfmpegServiceDeps {
  readonly toolchain: ToolchainResolverPort;
  readonly logger: LoggerPort;
  readonly run?: typeof runProcess;
}

function parsePositiveNumber(raw: unknown): number | undefined {
  const num =
    typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseFloat(raw) : Number.NaN;
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

function parsePositiveInt(raw: unknown): number | undefined {
  const num =
    typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : undefined;
}

function parseFfprobeJson(stdout: string): ProbedMediaInfo | null {
  try {
    const raw: unknown = JSON.parse(stdout);
    if (!raw || typeof raw !== 'object') {
      return null;
    }
    const parsed = raw as RawFfprobeOutput;
    const rawStreams: readonly unknown[] = Array.isArray(parsed.streams)
      ? (parsed.streams as readonly unknown[])
      : [];
    const streams: RawFfprobeStream[] = rawStreams.filter((s): s is RawFfprobeStream =>
      Boolean(s && typeof s === 'object'),
    );
    const videoStream = streams.find((s) => s.codec_type === 'video');
    const hasAudio = streams.some((s) => s.codec_type === 'audio');
    const durationSec = parsePositiveNumber(parsed.format?.duration);
    const width = parsePositiveInt(videoStream?.width);
    const height = parsePositiveInt(videoStream?.height);
    const formatName =
      typeof parsed.format?.format_name === 'string' && parsed.format.format_name.trim()
        ? parsed.format.format_name.trim()
        : undefined;

    return {
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      hasVideo: Boolean(videoStream),
      hasAudio,
      ...(formatName ? { formatName } : {}),
    };
  } catch {
    return null;
  }
}

export class FfmpegService {
  private readonly run: typeof runProcess;

  constructor(private readonly deps: FfmpegServiceDeps) {
    this.run = deps.run ?? runProcess;
  }

  async probeMedia(
    filePath: string,
    signal?: AbortSignal,
  ): Promise<Result<ProbedMediaInfo, AppError>> {
    const binRes = await this.deps.toolchain.resolveToolPath('ffprobe');
    if (!binRes.ok) {
      return binRes;
    }

    const res = await this.run({
      command: binRes.value,
      args: ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      timeoutMs: 30_000,
      signal,
    });

    if (res.aborted) {
      return err(createAppError('FORBIDDEN', '媒体探测已取消', { retryable: true }));
    }
    if (res.timedOut || res.exitCode !== 0) {
      this.deps.logger.warn('ffprobe failed', {
        filePath,
        exitCode: res.exitCode,
        timedOut: res.timedOut,
        stderr: res.stderr.slice(0, 500),
      });
      return err(
        createAppError('INTERNAL_ERROR', res.stderr.trim() || 'ffprobe failed', {
          retryable: false,
        }),
      );
    }

    const info = parseFfprobeJson(res.stdout);
    if (!info) {
      return err(
        createAppError('INTERNAL_ERROR', 'Failed to parse ffprobe JSON output', {
          retryable: false,
        }),
      );
    }
    return ok(info);
  }

  async extractCoverFrame(
    inputPath: string,
    outputPath: string,
    seekSec = 1,
    signal?: AbortSignal,
  ): Promise<Result<string, AppError>> {
    const clampedSeek = Number.isFinite(seekSec) && seekSec > 0 ? seekSec : 0;
    const first = await this.extractKeyframeAt(inputPath, clampedSeek, outputPath, signal);
    if (
      first.ok ||
      clampedSeek === 0 ||
      first.error.code === 'FORBIDDEN' ||
      first.error.code === 'NOT_FOUND'
    ) {
      return first;
    }
    return this.extractKeyframeAt(inputPath, 0, outputPath, signal);
  }

  async extractKeyframeAt(
    inputPath: string,
    seconds: number,
    outputPath: string,
    signal?: AbortSignal,
  ): Promise<Result<string, AppError>> {
    const binRes = await this.deps.toolchain.resolveToolPath('ffmpeg');
    if (!binRes.ok) {
      return binRes;
    }
    const seek = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    const res = await this.run({
      command: binRes.value,
      args: ['-y', '-ss', String(seek), '-i', inputPath, '-frames:v', '1', '-q:v', '3', outputPath],
      timeoutMs: 30_000,
      signal,
    });
    if (res.aborted) {
      return err(createAppError('FORBIDDEN', '抽帧已取消', { retryable: true }));
    }
    if (res.timedOut || res.exitCode !== 0) {
      return err(
        createAppError('INTERNAL_ERROR', res.stderr.trim() || 'ffmpeg frame extraction failed', {
          retryable: false,
        }),
      );
    }
    return ok(outputPath);
  }

  async extractMonoAudio(
    inputPath: string,
    outputPath: string,
    signal?: AbortSignal,
  ): Promise<Result<string, AppError>> {
    const binRes = await this.deps.toolchain.resolveToolPath('ffmpeg');
    if (!binRes.ok) {
      return binRes;
    }
    const res = await this.run({
      command: binRes.value,
      args: ['-y', '-i', inputPath, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', outputPath],
      timeoutMs: 10 * 60_000,
      signal,
    });
    if (res.aborted) {
      return err(createAppError('FORBIDDEN', '音频提取已取消', { retryable: true }));
    }
    if (res.timedOut || res.exitCode !== 0) {
      return err(
        createAppError('INTERNAL_ERROR', res.stderr.trim() || 'ffmpeg audio extraction failed', {
          retryable: false,
        }),
      );
    }
    return ok(outputPath);
  }
}
