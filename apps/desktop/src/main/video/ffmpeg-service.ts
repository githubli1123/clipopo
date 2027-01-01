import type { LoggerPort, ToolchainResolverPort } from '@clipopo/core';
import { createAppError, err, ok, type AppError, type Result } from '@clipopo/shared';
import { runProcess } from './process-runner.js';

const TEXT_SUBTITLE_CODECS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text']);

export interface ProbedSubtitleStream {
  readonly index: number;
  readonly codecName?: string;
  readonly language?: string;
}

export interface ProbedMediaInfo {
  readonly durationSec?: number;
  readonly width?: number;
  readonly height?: number;
  readonly hasVideo: boolean;
  readonly hasAudio: boolean;
  readonly formatName?: string;
  readonly subtitleStreams?: readonly ProbedSubtitleStream[];
}

interface RawFfprobeStream {
  readonly index?: unknown;
  readonly codec_type?: unknown;
  readonly codec_name?: unknown;
  readonly width?: unknown;
  readonly height?: unknown;
  readonly tags?: {
    readonly language?: unknown;
  };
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
    const subtitleStreams: ProbedSubtitleStream[] = [];
    for (const stream of streams) {
      if (stream.codec_type !== 'subtitle') continue;
      const idx =
        typeof stream.index === 'number' && Number.isInteger(stream.index) && stream.index >= 0
          ? stream.index
          : -1;
      if (idx < 0) continue;
      const codecName =
        typeof stream.codec_name === 'string' ? stream.codec_name.trim().toLowerCase() : '';
      if (codecName && !TEXT_SUBTITLE_CODECS.has(codecName)) continue;
      const language =
        typeof stream.tags?.language === 'string' && stream.tags.language.trim()
          ? stream.tags.language.trim()
          : undefined;
      subtitleStreams.push({
        index: idx,
        ...(codecName ? { codecName } : {}),
        ...(language ? { language } : {}),
      });
    }

    return {
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      hasVideo: Boolean(videoStream),
      hasAudio,
      ...(formatName ? { formatName } : {}),
      ...(subtitleStreams.length > 0 ? { subtitleStreams } : {}),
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
      args: [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        '-protocol_whitelist',
        'file',
        filePath,
      ],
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
      args: [
        '-y',
        '-ss',
        String(seek),
        '-protocol_whitelist',
        'file',
        '-i',
        inputPath,
        '-frames:v',
        '1',
        '-q:v',
        '3',
        outputPath,
      ],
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

  async extractAudioSegment(
    inputPath: string,
    startSec: number,
    durationSec: number,
    outputPath: string,
    signal: AbortSignal,
  ): Promise<Result<string, AppError>> {
    const tool = await this.deps.toolchain.resolveToolPath('ffmpeg');
    if (!tool.ok) return tool;
    const result = await this.run({
      command: tool.value,
      args: [
        '-nostdin',
        '-v',
        'error',
        '-y',
        '-ss',
        String(startSec),
        '-protocol_whitelist',
        'file',
        '-i',
        inputPath,
        '-t',
        String(durationSec),
        '-map',
        '0:a:0',
        '-map_metadata',
        '-1',
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '48k',
        '-f',
        'mp3',
        outputPath,
      ],
      timeoutMs: 300_000,
      signal,
    });
    if (result.aborted) return err(createAppError('FORBIDDEN', '音频提取已取消'));
    if (result.timedOut || result.exitCode !== 0)
      return err(
        createAppError(
          'INTERNAL_ERROR',
          result.timedOut ? '提取音频超时' : result.stderr.trim() || '提取音频失败',
        ),
      );
    return ok(outputPath);
  }

  async extractEmbeddedSubtitle(
    inputPath: string,
    streamIndex: number,
    outputVttPath: string,
    signal?: AbortSignal,
  ): Promise<Result<string, AppError>> {
    const binRes = await this.deps.toolchain.resolveToolPath('ffmpeg');
    if (!binRes.ok) {
      return binRes;
    }
    const res = await this.run({
      command: binRes.value,
      args: [
        '-y',
        '-i',
        inputPath,
        '-map',
        `0:${String(streamIndex)}`,
        '-f',
        'webvtt',
        outputVttPath,
      ],
      timeoutMs: 60_000,
      signal,
    });
    if (res.aborted) {
      return err(createAppError('FORBIDDEN', '字幕提取已取消', { retryable: true }));
    }
    if (res.timedOut || res.exitCode !== 0) {
      return err(
        createAppError('INTERNAL_ERROR', res.stderr.trim() || 'ffmpeg subtitle extraction failed', {
          retryable: false,
        }),
      );
    }
    return ok(outputVttPath);
  }
}
