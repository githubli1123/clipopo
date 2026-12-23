import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AsrPort, LoggerPort } from '@clipopo/core';
import { createAppError, err, ok, type MediaAsset } from '@clipopo/shared';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { FfmpegService } from './ffmpeg-service.js';
import type { OpenAiAsrConfig } from './openai-providers.js';
import type { ResolvedVideoSource, VideoTraceCallback } from './resolvers/registry.js';
import { fetchSafeExternal, writeResponseBodyToFile } from './safe-media-fetch.js';
import type { MediaStreamResult } from './remote-media-stream.js';
import type { VideoTranscriptCache } from './video-transcript-cache.js';
import {
  transcribeAudioFileWithChunking,
  type ResolvedTranscript,
  type VideoProgressCallback,
} from './video-transcript-resolver.js';

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

export async function downloadDirectAudioToTemp(params: {
  readonly url: string;
  readonly tempDir: string;
  readonly filePrefix: string;
  readonly refererUrl?: string;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly maxBytes?: number;
}): Promise<MediaStreamResult> {
  let outPath: string | null = null;
  try {
    const fetched = await fetchSafeExternal({
      url: params.url,
      headers: {
        'User-Agent': DESKTOP_UA,
        ...(params.refererUrl ? { Referer: params.refererUrl } : {}),
      },
      cookieSourceUrl: params.refererUrl,
      signal: params.signal,
      fetchImpl: params.fetchImpl,
    });
    if (!fetched.ok) {
      return fetched;
    }
    const { resp, finalUrl } = fetched.value;
    if (!resp.ok) {
      await resp.body?.cancel().catch(() => undefined);
      return err(
        createAppError('INTERNAL_ERROR', `音频直链下载失败 (HTTP ${String(resp.status)})`, {
          retryable: resp.status >= 500,
        }),
      );
    }
    const contentType = (resp.headers.get('content-type') ?? '').toLowerCase();
    const ext =
      contentType.includes('mp4') || /\.m4a(\?|$)/i.test(finalUrl)
        ? '.m4a'
        : contentType.includes('ogg') || /\.ogg(\?|$)/i.test(finalUrl)
          ? '.ogg'
          : '.mp3';
    outPath = join(params.tempDir, `${params.filePrefix}${ext}`);
    await mkdir(params.tempDir, { recursive: true });
    const written = await writeResponseBodyToFile({
      resp,
      outPath,
      maxBytes: params.maxBytes,
      signal: params.signal,
      emptyMessage: '音频直链返回空内容',
    });
    if (!written.ok) {
      return {
        ok: false,
        error: written.error,
        ...(written.exceededMaxBytes ? { exceededMaxBytes: true } : {}),
      };
    }
    return ok(written.value.outPath);
  } catch (error: unknown) {
    if (outPath) {
      await rm(outPath, { force: true }).catch(() => undefined);
    }
    if (params.signal?.aborted) {
      return err(createAppError('FORBIDDEN', '音频下载已取消', { retryable: true }));
    }
    return err(
      createAppError(
        'INTERNAL_ERROR',
        error instanceof Error ? error.message : '音频直链下载失败',
        { retryable: true, cause: error },
      ),
    );
  }
}

export async function processDirectAudioSource(
  params: {
    readonly taskId: string;
    readonly meta: ResolvedVideoSource;
    readonly sourceKey: string;
    readonly shouldArchive: boolean;
    readonly allowAsr: boolean;
    readonly asrConfig: OpenAiAsrConfig | null;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
    readonly onTrace?: VideoTraceCallback;
    readonly maxDownloadBytes?: number;
    readonly isSoftAutoLimit?: boolean;
  },
  deps: {
    readonly tempDir: string;
    readonly casStore: Pick<CasBlobStore, 'ingest'>;
    readonly ffmpegService: Pick<FfmpegService, 'splitAudioIntoChunks'>;
    readonly transcriptCache: Pick<VideoTranscriptCache, 'get' | 'set'>;
    readonly createAsr: (config: OpenAiAsrConfig) => AsrPort;
    readonly logger: LoggerPort;
  },
): Promise<{
  readonly tempMediaPath: string | null;
  readonly mediaBlobHash: string | null;
  readonly archiveState: MediaAsset['archiveState'];
  readonly transcript: ResolvedTranscript;
}> {
  const {
    taskId,
    meta,
    sourceKey,
    shouldArchive,
    allowAsr,
    asrConfig,
    signal,
    onProgress,
    onTrace,
  } = params;
  let transcript: ResolvedTranscript = { source: 'none', language: null, segments: [] };
  const cached = deps.transcriptCache.get(sourceKey);
  if (cached && cached.segments.length > 0) {
    onTrace?.('subtitles', 'cache_hit', `命中本地字幕缓存（${String(cached.segments.length)} 段）`);
    transcript = {
      source: cached.sourceType,
      language: cached.language,
      segments: cached.segments,
    };
  }

  let tempMediaPath: string | null = null;
  let mediaBlobHash: string | null = null;
  let archiveState: MediaAsset['archiveState'] = 'metadata_only';
  const needAudio =
    Boolean(meta.directAudioUrl) &&
    (shouldArchive || (transcript.segments.length === 0 && allowAsr && Boolean(asrConfig)));

  if (!needAudio || !meta.directAudioUrl || signal?.aborted) {
    return { tempMediaPath, mediaBlobHash, archiveState, transcript };
  }

  onProgress?.('downloading', '正在下载播客音频...');
  const audioDl = await downloadDirectAudioToTemp({
    url: meta.directAudioUrl,
    tempDir: deps.tempDir,
    filePrefix: `${taskId}-audio`,
    refererUrl: meta.refererUrl,
    signal,
    maxBytes: params.maxDownloadBytes,
  });
  if (!audioDl.ok) {
    const needsConfirm =
      Boolean(audioDl.exceededMaxBytes) && Boolean(params.isSoftAutoLimit) && shouldArchive;
    return {
      tempMediaPath,
      mediaBlobHash,
      archiveState: needsConfirm ? 'needs_confirm' : shouldArchive ? 'failed' : 'metadata_only',
      transcript: {
        source: 'none',
        language: null,
        segments: [],
        diagnostic: audioDl.error.message,
      },
    };
  }

  tempMediaPath = audioDl.value;
  onTrace?.('downloading', 'direct_audio', '播客音频下载完成');
  if (shouldArchive) {
    const ingested = await deps.casStore.ingest({
      kind: 'file_path',
      path: tempMediaPath,
      mimeType: tempMediaPath.endsWith('.m4a') ? 'audio/mp4' : 'audio/mpeg',
    });
    if (ingested.ok) {
      mediaBlobHash = ingested.value.hash;
      archiveState = 'archived';
    } else {
      archiveState = 'failed';
    }
  }
  if (transcript.segments.length === 0 && asrConfig && !signal?.aborted) {
    transcript = await transcribeAudioFileWithChunking(
      {
        taskId,
        audioFilePath: tempMediaPath,
        cacheKeys: [sourceKey, ...(mediaBlobHash ? [`media:${mediaBlobHash}`] : [])],
        asrConfig,
        ...(meta.durationSec !== undefined ? { durationSec: meta.durationSec } : {}),
        signal,
        onProgress,
      },
      deps,
    );
  }
  return { tempMediaPath, mediaBlobHash, archiveState, transcript };
}
