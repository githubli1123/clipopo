import { rm } from 'node:fs/promises';
import {
  buildCollapsibleTranscriptDetails,
  buildOfflineVideoNoteMarkdown,
  hasRealTranscriptTimestamps,
  summarizeVideoTranscript,
  type LlmPort,
  type LoggerPort,
} from '@clipopo/core';
import {
  formatVideoTimestamp,
  type VideoNoteStyle,
  type VideoTranscriptSource,
} from '@clipopo/shared';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import { fetchBilibiliSubtitles } from './bilibili-subtitles.js';
import type { FfmpegService } from './ffmpeg-service.js';
import type { OpenAiAsrConfig, OpenAiLlmConfig } from './openai-providers.js';
import type { VideoTraceCallback } from './resolvers/registry.js';
import {
  ASR_CHUNK_SECONDS,
  MAX_SINGLE_ASR_BYTES,
  transcribeAudioFileWithChunking,
  type AsrChunkingDeps,
  type ResolvedTranscript,
  type VideoProgressCallback,
} from './video-asr-chunker.js';
import { extractAndReplaceKeyframes, extractUniformPreviewFrames } from './video-keyframes.js';
import type { YtDlpRequestOptions, YtDlpService } from './ytdlp-service.js';

export {
  ASR_CHUNK_SECONDS,
  MAX_SINGLE_ASR_BYTES,
  transcribeAudioFileWithChunking,
  type AsrChunkingDeps,
  type ResolvedTranscript,
  type VideoProgressCallback,
};

export interface TranscriptResolverDeps extends AsrChunkingDeps {
  readonly ytDlp: Pick<YtDlpService, 'downloadSubtitles' | 'downloadAudio'>;
  readonly getCookieHeader: (url: string) => Promise<string>;
}

export interface NoteBuilderDeps {
  readonly casStore: Pick<CasBlobStore, 'ingest'>;
  readonly ffmpegService: Pick<FfmpegService, 'extractKeyframeAt'>;
  readonly createLlm: (config: OpenAiLlmConfig) => LlmPort;
  readonly logger: LoggerPort;
  readonly tempDir: string;
}

export async function resolveVideoTranscript(
  params: {
    readonly taskId: string;
    readonly url: string;
    readonly sourceKey: string;
    readonly isBilibili: boolean;
    readonly allowAsr: boolean;
    readonly asrConfig: OpenAiAsrConfig | null;
    readonly durationSec?: number;
    readonly ytDlpOpts: YtDlpRequestOptions;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
    readonly onTrace?: VideoTraceCallback;
  },
  deps: TranscriptResolverDeps,
): Promise<ResolvedTranscript> {
  const {
    taskId,
    url,
    sourceKey,
    isBilibili,
    allowAsr,
    asrConfig,
    durationSec,
    ytDlpOpts,
    signal,
    onProgress,
    onTrace,
  } = params;

  const cached = deps.transcriptCache.get(sourceKey);
  if (cached && cached.segments.length > 0) {
    onTrace?.('subtitles', 'cache_hit', `命中本地字幕缓存（${String(cached.segments.length)} 段）`);
    return { source: cached.sourceType, language: cached.language, segments: cached.segments };
  }

  onProgress?.('subtitles', '正在获取平台字幕...');
  if (isBilibili) {
    const bili = await fetchBilibiliSubtitles(
      url,
      { logger: deps.logger, getCookieHeader: deps.getCookieHeader },
      signal,
    );
    if (bili && bili.segments.length > 0) {
      onTrace?.(
        'subtitles',
        'bili_api',
        `命中 B 站字幕（${bili.language ?? 'zh'}，${String(bili.segments.length)} 段）`,
      );
      deps.transcriptCache.set({
        sourceKey,
        sourceType: 'platform_subtitle',
        language: bili.language,
        segments: bili.segments,
      });
      return { source: 'platform_subtitle', language: bili.language, segments: bili.segments };
    }
    onTrace?.('subtitles', 'bili_api_miss', '未命中 B 站直连字幕，尝试 yt-dlp');
  }

  const subRes = await deps.ytDlp.downloadSubtitles(url, deps.tempDir, `${taskId}-sub`, ytDlpOpts);
  if (subRes.ok && subRes.value && subRes.value.segments.length > 0) {
    onTrace?.(
      'subtitles',
      'ytdlp_subs',
      `命中平台字幕（${subRes.value.language}，${String(subRes.value.segments.length)} 段）`,
    );
    deps.transcriptCache.set({
      sourceKey,
      sourceType: 'platform_subtitle',
      language: subRes.value.language,
      segments: subRes.value.segments,
    });
    return {
      source: 'platform_subtitle',
      language: subRes.value.language,
      segments: subRes.value.segments,
    };
  }

  let lastDiagnostic: string | undefined;
  if (allowAsr && asrConfig && !signal?.aborted) {
    onProgress?.('downloading', '未找到平台字幕，正在提取音轨用于语音转写...');
    let audioPath: string | null = null;
    try {
      const audioRes = await deps.ytDlp.downloadAudio(
        url,
        deps.tempDir,
        `${taskId}-asr`,
        ytDlpOpts,
      );
      if (audioRes.ok) {
        audioPath = audioRes.value;
        const asrTranscript = await transcribeAudioFileWithChunking(
          {
            taskId,
            audioFilePath: audioPath,
            cacheKeys: [sourceKey],
            asrConfig,
            ...(durationSec !== undefined ? { durationSec } : {}),
            signal,
            onProgress,
          },
          deps,
        );
        if (asrTranscript.segments.length > 0) return asrTranscript;
        return asrTranscript;
      } else {
        lastDiagnostic = audioRes.error.message;
        deps.logger.warn('audio download for ASR failed', {
          taskId,
          code: audioRes.error.code,
          message: audioRes.error.message,
        });
      }
    } finally {
      if (audioPath) {
        await rm(audioPath, { force: true }).catch(() => undefined);
      }
    }
  }

  return {
    source: 'none',
    language: null,
    segments: [],
    ...(lastDiagnostic ? { diagnostic: lastDiagnostic } : {}),
  };
}

function transcriptSourceLabel(source: VideoTranscriptSource): string {
  switch (source) {
    case 'platform_subtitle':
      return '平台字幕';
    case 'asr':
      return '语音转写';
    case 'none':
      return '暂无字幕';
  }
}

export async function buildVideoNoteContent(
  params: {
    readonly taskId: string;
    readonly title: string;
    readonly mediaId: string;
    readonly durationSec?: number;
    readonly sourceUrl?: string | null;
    readonly transcript: ResolvedTranscript;
    readonly noteStyle: VideoNoteStyle;
    readonly videoFilePath?: string | null;
    readonly llmConfig: OpenAiLlmConfig | null;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
    readonly onTrace?: VideoTraceCallback;
  },
  deps: NoteBuilderDeps,
): Promise<{
  readonly contentMd: string;
  readonly extraAssetHashes: string[];
  readonly summaryMd?: string;
}> {
  const {
    taskId,
    title,
    mediaId,
    durationSec,
    sourceUrl,
    transcript,
    noteStyle,
    videoFilePath,
    llmConfig,
    signal,
    onProgress,
    onTrace,
  } = params;
  const hasTimestamps = hasRealTranscriptTimestamps(transcript.segments);

  let summaryDiagnostic: string | undefined;
  if (llmConfig && transcript.segments.length > 0 && !signal?.aborted) {
    const summaryRes = await summarizeVideoTranscript(deps.createLlm(llmConfig), {
      title,
      segments: transcript.segments,
      style: noteStyle,
      includeScreenshots: Boolean(videoFilePath) && hasTimestamps,
      hasTimestamps,
      ...(signal ? { signal } : {}),
      onProgress: (info) => {
        const prefix =
          info.phase === 'chunk'
            ? `第 ${String(info.current)}/${String(info.total)} 段 · `
            : info.phase === 'merge'
              ? '合并总结 · '
              : '';
        if (info.streamPhase === 'thinking') {
          onProgress?.(
            'summarizing',
            `${prefix}AI 思考中（已思考 ${String(info.reasoningChars ?? 0)} 字）...`,
          );
        } else if (info.streamPhase === 'writing') {
          onProgress?.(
            'summarizing',
            `${prefix}AI 撰写笔记中（已生成 ${String(info.contentChars ?? 0)} 字）...`,
          );
        } else if (info.phase === 'single') {
          onProgress?.('summarizing', '正在调用 AI 生成结构化中文视频笔记...');
        } else if (info.phase === 'chunk') {
          onProgress?.(
            'summarizing',
            `正在调用 AI 总结第 ${String(info.current)}/${String(info.total)} 段...`,
          );
        } else {
          onProgress?.('summarizing', `正在合并 ${String(info.total)} 段笔记为完整总结...`);
        }
      },
    });

    if (summaryRes.ok) {
      onTrace?.(
        'summarizing',
        'llm_summary',
        `AI 总结完成（${summaryRes.value.model}，${String(summaryRes.value.markdown.length)} 字）`,
      );
      let summaryMd = summaryRes.value.markdown;
      let extraAssetHashes: string[] = [];
      let previewSection = '';
      if (videoFilePath && !signal?.aborted) {
        if (hasTimestamps) {
          const kf = await extractAndReplaceKeyframes(
            { taskId, summaryMd, videoFilePath, signal, onProgress },
            deps,
          );
          summaryMd = kf.summaryMd;
          extraAssetHashes = kf.extraAssetHashes;
        } else if (durationSec && durationSec > 0) {
          const pv = await extractUniformPreviewFrames(
            { taskId, videoFilePath, durationSec, signal, onProgress },
            deps,
          );
          previewSection = pv.sectionMd;
          extraAssetHashes = pv.assetHashes;
        }
      }

      const metaParts: string[] = [];
      if (durationSec !== undefined && Number.isFinite(durationSec) && durationSec > 0) {
        metaParts.push(`时长：${formatVideoTimestamp(durationSec)}`);
      }
      metaParts.push(`转写来源：${transcriptSourceLabel(transcript.source)}`);
      if (sourceUrl?.trim()) {
        metaParts.push(`来源：[原链接](${sourceUrl.trim()})`);
      }

      const detailsBlock = buildCollapsibleTranscriptDetails(transcript.segments);
      const parts = [
        `![${title}](media://${mediaId})`,
        metaParts.map((p) => `> ${p}`).join('\n'),
        summaryMd,
        ...(previewSection ? [previewSection] : []),
        ...(detailsBlock ? [detailsBlock] : []),
      ];
      return {
        contentMd: parts.join('\n\n'),
        extraAssetHashes,
        summaryMd: previewSection ? `${summaryMd}\n\n${previewSection}` : summaryMd,
      };
    }

    if (!signal?.aborted) {
      summaryDiagnostic = summaryRes.error.message;
      onTrace?.(
        'summarizing',
        'llm_fallback',
        `AI 总结失败，回退纯字幕：${summaryRes.error.message}`,
      );
      deps.logger.warn('LLM video summary failed, falling back to offline timeline', {
        taskId,
        code: summaryRes.error.code,
        message: summaryRes.error.message,
      });
    }
  }

  let extraAssetHashes: string[] = [];
  let contentMd = buildOfflineVideoNoteMarkdown({
    title,
    mediaId,
    durationSec,
    sourceUrl,
    transcriptSource: transcript.source,
    segments: transcript.segments,
    ...(transcript.diagnostic ? { diagnostic: transcript.diagnostic } : {}),
    ...(summaryDiagnostic ? { summaryDiagnostic } : {}),
  });
  if (videoFilePath && durationSec && durationSec > 0 && !hasTimestamps && !signal?.aborted) {
    const pv = await extractUniformPreviewFrames(
      { taskId, videoFilePath, durationSec, signal, onProgress },
      deps,
    );
    extraAssetHashes = pv.assetHashes;
    if (pv.sectionMd) {
      contentMd = contentMd.replace('## 字幕与时间轴', `${pv.sectionMd}\n\n## 字幕与时间轴`);
    }
  }
  return { contentMd, extraAssetHashes };
}
