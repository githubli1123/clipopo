import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import type { AsrPort, LoggerPort } from '@clipopo/core';
import type { VideoTranscriptSegment, VideoTranscriptSource } from '@clipopo/shared';
import type { VideoJobStage } from '../../shared/ipc.js';
import type { FfmpegService } from './ffmpeg-service.js';
import type { OpenAiAsrConfig } from './openai-providers.js';
import type { VideoTranscriptCache } from './video-transcript-cache.js';

export const MAX_SINGLE_ASR_BYTES = 20 * 1024 * 1024;
export const ASR_CHUNK_SECONDS = 900;

export interface ResolvedTranscript {
  readonly source: VideoTranscriptSource;
  readonly language: string | null;
  readonly segments: readonly VideoTranscriptSegment[];
  readonly diagnostic?: string;
}

export interface VideoProgressCallback {
  (stage: VideoJobStage, message: string): void;
}

export interface AsrChunkingDeps {
  readonly ffmpegService: Pick<FfmpegService, 'splitAudioIntoChunks'>;
  readonly transcriptCache: Pick<VideoTranscriptCache, 'get' | 'set'>;
  readonly createAsr: (config: OpenAiAsrConfig) => AsrPort;
  readonly logger: LoggerPort;
  readonly tempDir: string;
}

async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function transcribeAudioFileWithChunking(
  params: {
    readonly taskId: string;
    readonly audioFilePath: string;
    readonly cacheKeys: readonly string[];
    readonly asrConfig: OpenAiAsrConfig;
    readonly durationSec?: number;
    readonly signal?: AbortSignal;
    readonly onProgress?: VideoProgressCallback;
  },
  deps: AsrChunkingDeps,
): Promise<ResolvedTranscript> {
  const { taskId, audioFilePath, cacheKeys, asrConfig, durationSec, signal, onProgress } = params;
  const audioHash = await sha256File(audioFilePath);
  const audioKey = `audio:${audioHash}`;
  const cachedAudio = deps.transcriptCache.get(audioKey);
  if (cachedAudio && cachedAudio.segments.length > 0) {
    for (const key of cacheKeys) {
      deps.transcriptCache.set({
        sourceKey: key,
        sourceType: 'asr',
        language: cachedAudio.language,
        segments: cachedAudio.segments,
      });
    }
    return { source: 'asr', language: cachedAudio.language, segments: cachedAudio.segments };
  }

  const fileInfo = await stat(audioFilePath);
  const asr = deps.createAsr(asrConfig);
  const maxSingleBytes =
    (asr as { readonly maxSingleFileBytes?: number }).maxSingleFileBytes ?? MAX_SINGLE_ASR_BYTES;
  const mergedSegments: VideoTranscriptSegment[] = [];
  let language: string | null = asrConfig.language ?? null;

  if (fileInfo.size <= maxSingleBytes) {
    onProgress?.('transcribing', '正在使用 Whisper/ASR 转写音频...');
    const res = await asr.transcribe({
      audioFilePath,
      mimeType: 'audio/mpeg',
      ...(asrConfig.language ? { language: asrConfig.language } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(signal ? { signal } : {}),
    });
    if (!res.ok || res.value.segments.length === 0) {
      if (!res.ok) {
        deps.logger.warn('ASR transcription failed', {
          taskId,
          code: res.error.code,
          message: res.error.message,
        });
        return { source: 'none', language: null, segments: [], diagnostic: res.error.message };
      }
      return { source: 'none', language: null, segments: [], diagnostic: 'ASR 返回空转写结果' };
    }
    language = res.value.language ?? language;
    mergedSegments.push(...res.value.segments);
  } else {
    onProgress?.('transcribing', '音频超过 20MB，正在切片分段转写...');
    const splitRes = await deps.ffmpegService.splitAudioIntoChunks(
      audioFilePath,
      deps.tempDir,
      `${taskId}-asr-chunk`,
      ASR_CHUNK_SECONDS,
      signal,
    );
    if (!splitRes.ok) {
      deps.logger.warn('audio chunk split failed', { taskId, message: splitRes.error.message });
      return {
        source: 'none',
        language: null,
        segments: [],
        diagnostic: `音频分片失败：${splitRes.error.message}`,
      };
    }
    const chunks = splitRes.value;
    let lastChunkError = '';
    try {
      for (let i = 0; i < chunks.length; i++) {
        if (signal?.aborted) {
          return { source: 'none', language: null, segments: [], diagnostic: '转写已取消' };
        }
        const chunkPath = chunks[i];
        if (!chunkPath) continue;
        onProgress?.(
          'transcribing',
          `正在转写音频分片 ${String(i + 1)}/${String(chunks.length)}...`,
        );
        const res = await asr.transcribe({
          audioFilePath: chunkPath,
          mimeType: 'audio/mpeg',
          ...(asrConfig.language ? { language: asrConfig.language } : {}),
          durationSec: ASR_CHUNK_SECONDS,
          ...(signal ? { signal } : {}),
        });
        if (!res.ok) {
          lastChunkError = res.error.message;
          deps.logger.warn('ASR chunk failed', { taskId, chunk: i, message: res.error.message });
          continue;
        }
        language = res.value.language ?? language;
        const offsetSec = i * ASR_CHUNK_SECONDS;
        for (const seg of res.value.segments) {
          mergedSegments.push({
            startSec: seg.startSec + offsetSec,
            endSec: seg.endSec + offsetSec,
            text: seg.text,
          });
        }
      }
    } finally {
      await Promise.all(chunks.map((c) => rm(c, { force: true }).catch(() => undefined)));
    }
    if (mergedSegments.length === 0) {
      return {
        source: 'none',
        language: null,
        segments: [],
        diagnostic: lastChunkError || '所有音频分片均未返回有效转写',
      };
    }
  }

  if (mergedSegments.length === 0) {
    return { source: 'none', language: null, segments: [], diagnostic: 'ASR 返回空转写结果' };
  }
  const uniqueKeys = [...new Set([audioKey, ...cacheKeys])];
  for (const key of uniqueKeys) {
    deps.transcriptCache.set({
      sourceKey: key,
      sourceType: 'asr',
      language,
      segments: mergedSegments,
    });
  }
  return { source: 'asr', language, segments: mergedSegments };
}
