import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import type { AsrPort, LoggerPort } from '@clipopo/core';
import type { VideoTranscriptSegment } from '@clipopo/shared';
import type { FfmpegService, ProbedMediaInfo, ProbedSubtitleStream } from './ffmpeg-service.js';
import type { OpenAiAsrConfig } from './openai-providers.js';
import { parseSubtitleContent } from './subtitle-parser.js';
import type { VideoTranscriptCache } from './video-transcript-cache.js';
import {
  transcribeAudioFileWithChunking,
  type ResolvedTranscript,
  type VideoProgressCallback,
} from './video-transcript-resolver.js';

const SIDECAR_EXT_RE = /\.(srt|vtt|ass|ssa)$/i;

export interface LocalSubtitleExtractorDeps {
  readonly ffmpegService: Pick<
    FfmpegService,
    'extractEmbeddedSubtitle' | 'extractMonoAudio' | 'splitAudioIntoChunks'
  >;
  readonly transcriptCache: Pick<VideoTranscriptCache, 'get' | 'set'>;
  readonly createAsr: (config: OpenAiAsrConfig) => AsrPort;
  readonly logger: LoggerPort;
  readonly tempDir: string;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scoreSidecarCandidate(stem: string, fileName: string): number {
  const ext = extname(fileName);
  const withoutExt = fileName.slice(0, -ext.length);
  const suffix = withoutExt
    .slice(stem.length)
    .replace(/^[._-]/, '')
    .toLowerCase();
  if (/^(zh|chs|cht|cmn|chinese|cn)/.test(suffix)) return 0;
  if (!suffix) return 1;
  if (/^(en|eng|english)/.test(suffix)) return 2;
  return 3;
}

export async function findSidecarSubtitle(videoPath: string): Promise<{
  readonly language: string | null;
  readonly segments: readonly VideoTranscriptSegment[];
} | null> {
  const dir = dirname(videoPath);
  const base = basename(videoPath);
  const ext = extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  if (!stem) return null;

  const matcher = new RegExp(`^${escapeRegex(stem)}(?:[._-][^./\\\\]+)?\\.(srt|vtt|ass|ssa)$`, 'i');
  const entries = await readdir(dir).catch(() => []);
  const candidates = entries
    .filter((name) => SIDECAR_EXT_RE.test(name) && matcher.test(name))
    .sort((a, b) => scoreSidecarCandidate(stem, a) - scoreSidecarCandidate(stem, b));

  for (const name of candidates) {
    try {
      const content = await readFile(join(dir, name), 'utf8');
      const segments = parseSubtitleContent(content, extname(name));
      if (segments.length > 0) {
        const withoutExt = name.slice(0, -extname(name).length);
        const suffix = withoutExt
          .slice(stem.length)
          .replace(/^[._-]/, '')
          .trim();
        return { language: suffix || null, segments };
      }
    } catch {
      // Skip unreadable sidecar subtitle files
    }
  }
  return null;
}

function pickSubtitleStream(streams: readonly ProbedSubtitleStream[]): ProbedSubtitleStream | null {
  if (streams.length === 0) return null;
  const zh = streams.find((s) => /^(zh|chi|zho|chs|cht|cmn)/i.test(s.language ?? ''));
  if (zh) return zh;
  const en = streams.find((s) => /^(en|eng)/i.test(s.language ?? ''));
  if (en) return en;
  return streams[0] ?? null;
}

export async function extractLocalVideoTranscript(
  params: {
    readonly taskId: string;
    readonly filePath: string;
    readonly cacheKey: string;
    readonly probed: ProbedMediaInfo | null;
    readonly asrConfig: OpenAiAsrConfig | null;
    readonly allowSidecar?: boolean;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
  },
  deps: LocalSubtitleExtractorDeps,
): Promise<ResolvedTranscript> {
  const {
    taskId,
    filePath,
    cacheKey,
    probed,
    asrConfig,
    allowSidecar = true,
    signal,
    onProgress,
  } = params;

  const cached = deps.transcriptCache.get(cacheKey);
  if (cached && cached.segments.length > 0) {
    return { source: cached.sourceType, language: cached.language, segments: cached.segments };
  }

  onProgress?.('subtitles', '正在检测外挂与内嵌字幕...');

  if (allowSidecar) {
    const sidecar = await findSidecarSubtitle(filePath);
    if (sidecar && sidecar.segments.length > 0) {
      deps.transcriptCache.set({
        sourceKey: cacheKey,
        sourceType: 'platform_subtitle',
        language: sidecar.language,
        segments: sidecar.segments,
      });
      return {
        source: 'platform_subtitle',
        language: sidecar.language,
        segments: sidecar.segments,
      };
    }
  }

  const stream = probed?.subtitleStreams ? pickSubtitleStream(probed.subtitleStreams) : null;
  if (stream && !signal?.aborted) {
    const vttPath = join(deps.tempDir, `${taskId}-embedded.vtt`);
    try {
      await mkdir(deps.tempDir, { recursive: true });
      const extRes = await deps.ffmpegService.extractEmbeddedSubtitle(
        filePath,
        stream.index,
        vttPath,
        signal,
      );
      if (extRes.ok) {
        const content = await readFile(vttPath, 'utf8');
        const segments = parseSubtitleContent(content, '.vtt');
        if (segments.length > 0) {
          deps.transcriptCache.set({
            sourceKey: cacheKey,
            sourceType: 'platform_subtitle',
            language: stream.language ?? null,
            segments,
          });
          return {
            source: 'platform_subtitle',
            language: stream.language ?? null,
            segments,
          };
        }
      }
    } catch (error: unknown) {
      deps.logger.warn('embedded subtitle extraction failed', { taskId, error });
    } finally {
      await rm(vttPath, { force: true }).catch(() => undefined);
    }
  }

  if (!asrConfig) {
    return {
      source: 'none',
      language: null,
      segments: [],
      diagnostic: '未发现外挂/内嵌字幕，且未启用 BYOK 语音转写（可在设置 → AI 与转写中配置）',
    };
  }

  if (probed?.hasAudio === false) {
    return {
      source: 'none',
      language: null,
      segments: [],
      diagnostic:
        '该视频文件不包含音轨（可能是 DASH 纯画面流），无法进行语音转写；如需完整有声播放与转写，请导入含音轨的视频或音频文件',
    };
  }

  if (!signal?.aborted) {
    onProgress?.('extracting', '未发现可用字幕，正在提取 16kHz 单声道音轨...');
    const audioPath = join(deps.tempDir, `${taskId}-mono.mp3`);
    try {
      await mkdir(deps.tempDir, { recursive: true });
      const audioRes = await deps.ffmpegService.extractMonoAudio(filePath, audioPath, signal);
      if (audioRes.ok) {
        return await transcribeAudioFileWithChunking(
          {
            taskId,
            audioFilePath: audioPath,
            cacheKeys: [cacheKey],
            asrConfig,
            ...(probed?.durationSec !== undefined ? { durationSec: probed.durationSec } : {}),
            signal,
            onProgress,
          },
          deps,
        );
      }
      deps.logger.warn('mono audio extraction failed', {
        taskId,
        message: audioRes.error.message,
      });
      return {
        source: 'none',
        language: null,
        segments: [],
        diagnostic: `音轨提取失败：${audioRes.error.message}`,
      };
    } finally {
      await rm(audioPath, { force: true }).catch(() => undefined);
    }
  }

  return { source: 'none', language: null, segments: [], diagnostic: '转写已取消' };
}
