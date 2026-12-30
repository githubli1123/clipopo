import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createAppError, err, ok, type MediaAsset } from '@clipopo/shared';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { ResolvedVideoSource, VideoTraceCallback } from './resolvers/registry.js';
import { fetchSafeExternal, writeResponseBodyToFile } from './safe-media-fetch.js';
import type { MediaStreamResult } from './remote-media-stream.js';
import type { VideoTranscriptCache } from './video-transcript-cache.js';
import {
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
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
    readonly onTrace?: VideoTraceCallback;
    readonly maxDownloadBytes?: number;
    readonly isSoftAutoLimit?: boolean;
  },
  deps: {
    readonly tempDir: string;
    readonly casStore: Pick<CasBlobStore, 'ingest'>;
    readonly transcriptCache: Pick<VideoTranscriptCache, 'get' | 'set'>;
  },
): Promise<{
  readonly tempMediaPath: string | null;
  readonly mediaBlobHash: string | null;
  readonly archiveState: MediaAsset['archiveState'];
  readonly transcript: ResolvedTranscript;
}> {
  const { taskId, meta, sourceKey, shouldArchive, signal, onProgress, onTrace } = params;
  let transcript: ResolvedTranscript = { source: 'none', language: null, segments: [] };
  signal?.throwIfAborted();
  const cached = deps.transcriptCache.get(sourceKey);
  if (cached && cached.segments.length > 0) {
    onTrace?.('subtitles', 'cache_hit', `命中本地字幕缓存（${String(cached.segments.length)} 段）`);
    transcript = {
      source: cached.sourceType,
      language: cached.language,
      segments: cached.segments,
    };
  }

  if (!shouldArchive || !meta.directAudioUrl || signal?.aborted) {
    return { tempMediaPath: null, mediaBlobHash: null, archiveState: 'metadata_only', transcript };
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
    const needsConfirm = audioDl.exceededMaxBytes && params.isSoftAutoLimit;
    return {
      tempMediaPath: null,
      mediaBlobHash: null,
      archiveState: needsConfirm ? 'needs_confirm' : 'failed',
      transcript: transcript.segments.length
        ? transcript
        : { ...transcript, diagnostic: audioDl.error.message },
    };
  }

  const tempMediaPath = audioDl.value;
  onTrace?.('downloading', 'direct_audio', '播客音频下载完成');
  const ingested = await deps.casStore.ingest({
    kind: 'file_path',
    path: tempMediaPath,
    mimeType: tempMediaPath.endsWith('.m4a') ? 'audio/mp4' : 'audio/mpeg',
  });
  return {
    tempMediaPath,
    mediaBlobHash: ingested.ok ? ingested.value.hash : null,
    archiveState: ingested.ok ? 'archived' : 'failed',
    transcript,
  };
}
