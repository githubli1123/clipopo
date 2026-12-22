import { mkdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import type { AsrPort, LlmPort, LoggerPort } from '@clipopo/core';
import {
  createAppError,
  err,
  ok,
  resolveEffectiveSyncPolicy,
  type AppError,
  type MediaAsset,
  type Result,
  type SyncPolicy,
} from '@clipopo/shared';
import type { VideoJobStage } from '../../shared/ipc.js';
import type { LocalStore } from '../db/local-store.js';
import type { LocalDocument } from '../db/types.js';
import type { MdMirrorService } from '../mirror/md-mirror.js';
import { reclaimUnreferencedBlobsNow } from '../storage/blob-gc.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import { guessMimeFromPath } from '../storage/mime.js';
import type { FfmpegService, ProbedMediaInfo } from './ffmpeg-service.js';
import { extractLocalVideoTranscript } from './local-subtitle-extractor.js';
import { createAsrAdapter } from './asr-factory.js';
import {
  OpenAiCompatibleLlmAdapter,
  type OpenAiAsrConfig,
  type OpenAiLlmConfig,
} from './openai-providers.js';
import type { VideoTraceCallback } from './resolvers/registry.js';
import type { VideoSettingsStore } from './video-settings-store.js';
import type { VideoTranscriptCache } from './video-transcript-cache.js';
import { buildVideoNoteContent, type ResolvedTranscript } from './video-transcript-resolver.js';

export interface LocalVideoImportInput {
  readonly taskId: string;
  readonly filePath: string;
  readonly syncPolicy?: SyncPolicy;
  readonly title?: string;
}

export interface LocalVideoImportRunOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (stage: VideoJobStage, message: string) => void;
  readonly onTrace?: VideoTraceCallback;
}

export interface LocalVideoImporterDeps {
  readonly localStore: LocalStore;
  readonly casStore: CasBlobStore;
  readonly mdMirror: MdMirrorService;
  readonly ffmpegService: FfmpegService;
  readonly logger: LoggerPort;
  readonly tempDir?: string;
  readonly transcriptCache?: Pick<VideoTranscriptCache, 'get' | 'set'>;
  readonly settingsStore?: Pick<
    VideoSettingsStore,
    'getSettings' | 'getResolvedLlmConfig' | 'getResolvedAsrConfig'
  >;
  readonly createLlm?: (config: OpenAiLlmConfig) => LlmPort;
  readonly createAsr?: (config: OpenAiAsrConfig) => AsrPort;
  readonly onDocumentChanged?: () => void;
}

function defaultTitleFromPath(filePath: string): string {
  const base = basename(filePath);
  const ext = extname(base);
  const stripped = ext ? base.slice(0, -ext.length) : base;
  return stripped.trim() || base || '未命名视频';
}

export class LocalVideoImporter {
  private readonly tempDir: string;

  constructor(private readonly deps: LocalVideoImporterDeps) {
    this.tempDir = deps.tempDir ?? join(tmpdir(), 'clipopo-video');
  }

  async importLocalFile(
    input: LocalVideoImportInput,
    runOptions?: LocalVideoImportRunOptions,
  ): Promise<Result<LocalDocument, AppError>> {
    const { signal, onProgress, onTrace } = runOptions ?? {};
    if (signal?.aborted) {
      return err(createAppError('FORBIDDEN', '视频导入已取消', { retryable: true }));
    }

    let fileSize: number;
    try {
      const info = await stat(input.filePath);
      if (!info.isFile() || info.size <= 0) {
        return err(
          createAppError('INVALID_INPUT', '所选文件为空或不是有效文件', { retryable: false }),
        );
      }
      fileSize = info.size;
    } catch (error: unknown) {
      return err(
        createAppError('NOT_FOUND', '无法读取所选媒体文件', { retryable: false, cause: error }),
      );
    }

    const mimeType = guessMimeFromPath(input.filePath);
    const isVideo = mimeType.startsWith('video/');
    const isAudio = mimeType.startsWith('audio/');
    if (!isVideo && !isAudio) {
      return err(
        createAppError(
          'INVALID_INPUT',
          `不支持的媒体文件格式：${extname(input.filePath) || mimeType}`,
          {
            retryable: false,
          },
        ),
      );
    }

    onProgress?.('probing', '正在探测媒体元信息...');
    let probed: ProbedMediaInfo | null = null;
    const probeRes = await this.deps.ffmpegService.probeMedia(input.filePath, signal);
    if (probeRes.ok) {
      probed = probeRes.value;
    } else if (signal?.aborted || probeRes.error.code === 'FORBIDDEN') {
      return err(createAppError('FORBIDDEN', '视频导入已取消', { retryable: true }));
    } else {
      this.deps.logger.warn(
        'ffprobe unavailable or failed; continuing local import without metadata',
        {
          filePath: input.filePath,
          code: probeRes.error.code,
          message: probeRes.error.message,
        },
      );
    }

    if (signal?.aborted) {
      return err(createAppError('FORBIDDEN', '视频导入已取消', { retryable: true }));
    }

    onProgress?.(
      'archiving',
      `正在流式归档媒体文件（${Math.max(1, Math.round(fileSize / 1024 / 1024))} MB）...`,
    );
    const ingestRes = await this.deps.casStore.ingest({
      kind: 'file_path',
      path: input.filePath,
      mimeType,
    });
    if (!ingestRes.ok) {
      return ingestRes;
    }
    const mediaHash = ingestRes.value.hash;
    const assetHashes: string[] = [mediaHash];
    const cancelAndReclaim = async (): Promise<Result<LocalDocument, AppError>> => {
      await reclaimUnreferencedBlobsNow({
        localStore: this.deps.localStore,
        casStore: this.deps.casStore,
        logger: this.deps.logger,
        hashes: assetHashes,
      });
      return err(createAppError('FORBIDDEN', '视频导入已取消', { retryable: true }));
    };
    onTrace?.(
      'archiving',
      'cas_ingest',
      `已归档媒体 ${Math.max(1, Math.round(fileSize / 1024 / 1024))} MB`,
    );

    let posterBlobHash: string | null = null;
    if (isVideo && (probed === null || probed.hasVideo) && !signal?.aborted) {
      const coverPath = join(this.tempDir, `${input.taskId}-cover.jpg`);
      try {
        await mkdir(this.tempDir, { recursive: true });
        const seekSec =
          probed?.durationSec !== undefined ? Math.min(2, Math.floor(probed.durationSec / 4)) : 1;
        const coverRes = await this.deps.ffmpegService.extractCoverFrame(
          input.filePath,
          coverPath,
          seekSec,
          signal,
        );
        if (coverRes.ok) {
          const coverIngest = await this.deps.casStore.ingest({
            kind: 'file_path',
            path: coverPath,
            mimeType: 'image/jpeg',
          });
          if (coverIngest.ok) {
            posterBlobHash = coverIngest.value.hash;
            assetHashes.push(posterBlobHash);
          }
        } else if (signal?.aborted || coverRes.error.code === 'FORBIDDEN') {
          return await cancelAndReclaim();
        } else {
          this.deps.logger.warn('cover frame extraction skipped', {
            filePath: input.filePath,
            code: coverRes.error.code,
          });
        }
      } finally {
        await rm(coverPath, { force: true }).catch(() => undefined);
      }
    }

    if (signal?.aborted) {
      return await cancelAndReclaim();
    }

    const title = input.title?.trim() || defaultTitleFromPath(input.filePath);
    const settings = this.deps.settingsStore?.getSettings();
    const llmConfig = this.deps.settingsStore?.getResolvedLlmConfig(true) ?? null;
    const asrConfig = this.deps.settingsStore?.getResolvedAsrConfig(true) ?? null;
    const createLlm =
      this.deps.createLlm ??
      ((cfg) => new OpenAiCompatibleLlmAdapter(cfg, undefined, this.deps.logger));
    const createAsr = this.deps.createAsr ?? ((cfg) => createAsrAdapter(cfg));

    let transcript: ResolvedTranscript = { source: 'none', language: null, segments: [] };
    if (this.deps.transcriptCache && this.deps.settingsStore && !signal?.aborted) {
      transcript = await extractLocalVideoTranscript(
        {
          taskId: input.taskId,
          filePath: input.filePath,
          cacheKey: `media:${mediaHash}`,
          probed,
          asrConfig,
          signal,
          onProgress,
        },
        {
          ffmpegService: this.deps.ffmpegService,
          transcriptCache: this.deps.transcriptCache,
          createAsr,
          logger: this.deps.logger,
          tempDir: this.tempDir,
        },
      );
    }

    const built = await buildVideoNoteContent(
      {
        taskId: input.taskId,
        title,
        mediaId: 'v1',
        durationSec: probed?.durationSec,
        transcript,
        noteStyle: settings?.noteStyle ?? 'concise',
        videoFilePath: isVideo ? input.filePath : null,
        llmConfig,
        signal,
        onProgress,
        onTrace,
      },
      {
        casStore: this.deps.casStore,
        ffmpegService: this.deps.ffmpegService,
        createLlm,
        logger: this.deps.logger,
        tempDir: this.tempDir,
      },
    );
    assetHashes.push(...built.extraAssetHashes);
    if (signal?.aborted) {
      return await cancelAndReclaim();
    }

    const asset: MediaAsset = {
      id: 'v1',
      kind: isAudio ? 'audio' : 'video',
      sourceUrl: `local://${basename(input.filePath)}`,
      title,
      mimeType,
      ...(probed?.durationSec !== undefined ? { durationSec: probed.durationSec } : {}),
      ...(probed?.width !== undefined ? { width: probed.width } : {}),
      ...(probed?.height !== undefined ? { height: probed.height } : {}),
      role: 'content',
      archiveState: 'archived',
      blobHash: mediaHash,
      posterBlobHash,
      status: 'local',
    };

    const requestedPolicy: SyncPolicy = input.syncPolicy ?? 'inherit';
    const effective = resolveEffectiveSyncPolicy(
      requestedPolicy,
      this.deps.localStore.getDefaultSyncPolicy(),
    );

    const doc = this.deps.localStore.createDocument({
      kind: 'video_note',
      title,
      contentMd: built.contentMd,
      tags: [],
      sourceUrl: null,
      clipRule: 'video:local',
      assetHashes: [...new Set(assetHashes)],
      mediaManifest: [asset],
      syncPolicy: requestedPolicy,
    });

    await this.deps.mdMirror.syncDocument(doc);
    if (effective === 'cloud_sync') {
      this.deps.onDocumentChanged?.();
    }
    return ok(doc);
  }
}
