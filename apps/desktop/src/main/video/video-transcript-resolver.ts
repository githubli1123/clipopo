import {
  buildOfflineVideoNoteMarkdown,
  hasRealTranscriptTimestamps,
  type LoggerPort,
} from '@clipopo/core';
import type { VideoTranscriptSegment, VideoTranscriptSource } from '@clipopo/shared';
import type { VideoJobStage } from '../../shared/ipc.js';
import { fetchBilibiliSubtitles } from './bilibili-subtitles.js';
import type { VideoTraceCallback } from './resolvers/registry.js';
import { extractUniformPreviewFrames, type KeyframeDeps } from './video-keyframes.js';
import type { VideoTranscriptCache } from './video-transcript-cache.js';
import type { YtDlpRequestOptions, YtDlpService } from './ytdlp-service.js';

export interface ResolvedTranscript {
  readonly source: VideoTranscriptSource;
  readonly language: string | null;
  readonly segments: readonly VideoTranscriptSegment[];
  readonly diagnostic?: string;
}

export type VideoProgressCallback = (stage: VideoJobStage, message: string) => void;

interface TranscriptResolverDeps {
  readonly ytDlp: Pick<YtDlpService, 'downloadSubtitles'>;
  readonly getCookieHeader: (url: string) => Promise<string>;
  readonly transcriptCache: Pick<VideoTranscriptCache, 'get' | 'set'>;
  readonly logger: LoggerPort;
  readonly tempDir: string;
}

export async function resolveVideoTranscript(
  params: {
    readonly taskId: string;
    readonly url: string;
    readonly sourceKey: string;
    readonly isBilibili: boolean;
    readonly ytDlpOpts: YtDlpRequestOptions;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
    readonly onTrace?: VideoTraceCallback;
  },
  deps: TranscriptResolverDeps,
): Promise<ResolvedTranscript> {
  const { taskId, url, sourceKey, isBilibili, ytDlpOpts, signal, onProgress, onTrace } = params;

  if (signal?.aborted) return { source: 'none', language: null, segments: [] };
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
    if (signal?.aborted) return { source: 'none', language: null, segments: [] };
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
  if (signal?.aborted) return { source: 'none', language: null, segments: [] };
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

  const diagnostic = subRes.ok ? undefined : subRes.error.message;
  if (diagnostic) onTrace?.('subtitles', 'subtitle_error', diagnostic);
  return { source: 'none', language: null, segments: [], diagnostic };
}

export async function buildVideoNoteContent(
  params: {
    readonly taskId: string;
    readonly title: string;
    readonly mediaId: string;
    readonly durationSec?: number;
    readonly sourceUrl?: string | null;
    readonly transcript: ResolvedTranscript;
    readonly videoFilePath?: string | null;
    readonly includePreviewWithTranscript?: boolean;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
  },
  deps: KeyframeDeps,
): Promise<{
  readonly contentMd: string;
  readonly extraAssetHashes: string[];
  readonly frames: { hash: string; startSec: number }[];
}> {
  const {
    taskId,
    title,
    mediaId,
    durationSec,
    sourceUrl,
    transcript,
    videoFilePath,
    signal,
    onProgress,
  } = params;
  const hasTimestamps = hasRealTranscriptTimestamps(transcript.segments);

  let frames: { hash: string; startSec: number }[] = [];
  let contentMd = buildOfflineVideoNoteMarkdown({
    title,
    mediaId,
    durationSec,
    sourceUrl,
    transcriptSource: transcript.source,
    segments: transcript.segments,
    ...(transcript.diagnostic ? { diagnostic: transcript.diagnostic } : {}),
  });
  if (
    videoFilePath &&
    durationSec &&
    durationSec > 0 &&
    (!hasTimestamps || params.includePreviewWithTranscript) &&
    !signal?.aborted
  ) {
    const pv = await extractUniformPreviewFrames(
      { taskId, videoFilePath, durationSec, signal, onProgress },
      deps,
    );
    frames = pv.frames;
    if (pv.sectionMd) {
      contentMd = contentMd.replace('## 字幕与时间轴', `${pv.sectionMd}\n\n## 字幕与时间轴`);
    }
  }
  return { contentMd, extraAssetHashes: frames.map((f) => f.hash), frames };
}
