import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { parseScreenshotMarkers, replaceScreenshotMarkers } from '@clipopo/core';
import { formatBlobUri, formatVideoTimestamp, formatVideoTimestampLink } from '@clipopo/shared';
import type { VideoJobStage } from '../../shared/ipc.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { FfmpegService } from './ffmpeg-service.js';

export const MAX_KEYFRAMES = 10;

export interface KeyframeDeps {
  readonly casStore: Pick<CasBlobStore, 'ingest'>;
  readonly ffmpegService: Pick<FfmpegService, 'extractKeyframeAt'>;
  readonly tempDir: string;
}

export async function extractAndReplaceKeyframes(
  params: {
    readonly taskId: string;
    readonly summaryMd: string;
    readonly videoFilePath: string;
    readonly signal?: AbortSignal;
    readonly onProgress?: (stage: VideoJobStage, message: string) => void;
  },
  deps: KeyframeDeps,
): Promise<{ readonly summaryMd: string; readonly extraAssetHashes: string[] }> {
  const markers = parseScreenshotMarkers(params.summaryMd).slice(0, MAX_KEYFRAMES);
  if (markers.length === 0) {
    return { summaryMd: params.summaryMd, extraAssetHashes: [] };
  }
  params.onProgress?.('screenshotting', `正在抽取 ${String(markers.length)} 张关键帧截图...`);
  await mkdir(deps.tempDir, { recursive: true });
  const blobBySecond = new Map<number, string>();
  const extraAssetHashes: string[] = [];

  for (const marker of markers) {
    if (params.signal?.aborted) break;
    const framePath = join(deps.tempDir, `${params.taskId}-kf-${String(marker.seconds)}.jpg`);
    try {
      const frameRes = await deps.ffmpegService.extractKeyframeAt(
        params.videoFilePath,
        marker.seconds,
        framePath,
        params.signal,
      );
      if (!frameRes.ok) continue;
      const ingested = await deps.casStore.ingest({
        kind: 'file_path',
        path: framePath,
        mimeType: 'image/jpeg',
      });
      if (!ingested.ok) continue;
      blobBySecond.set(marker.seconds, ingested.value.hash);
      extraAssetHashes.push(ingested.value.hash);
    } finally {
      await rm(framePath, { force: true }).catch(() => undefined);
    }
  }

  return {
    summaryMd: replaceScreenshotMarkers(params.summaryMd, blobBySecond),
    extraAssetHashes,
  };
}

export async function extractUniformPreviewFrames(
  params: {
    readonly taskId: string;
    readonly videoFilePath: string;
    readonly durationSec: number;
    readonly signal?: AbortSignal;
    readonly onProgress?: (stage: VideoJobStage, message: string) => void;
  },
  deps: KeyframeDeps,
): Promise<{ readonly sectionMd: string; readonly assetHashes: string[] }> {
  if (!Number.isFinite(params.durationSec) || params.durationSec <= 0) {
    return { sectionMd: '', assetHashes: [] };
  }
  const count = params.durationSec < 300 ? 4 : params.durationSec < 900 ? 5 : 6;
  const start = params.durationSec * 0.1;
  const end = params.durationSec * 0.9;
  const step = count > 1 ? (end - start) / (count - 1) : 0;
  const timestamps = Array.from({ length: count }, (_, idx) => Math.floor(start + step * idx));

  params.onProgress?.('screenshotting', `正在生成 ${String(count)} 张视频画面预览...`);
  await mkdir(deps.tempDir, { recursive: true });
  const blocks: string[] = [];
  const assetHashes: string[] = [];

  for (const sec of timestamps) {
    if (params.signal?.aborted) break;
    const framePath = join(deps.tempDir, `${params.taskId}-preview-${String(sec)}.jpg`);
    try {
      const frameRes = await deps.ffmpegService.extractKeyframeAt(
        params.videoFilePath,
        sec,
        framePath,
        params.signal,
      );
      if (!frameRes.ok) continue;
      const ingested = await deps.casStore.ingest({
        kind: 'file_path',
        path: framePath,
        mimeType: 'image/jpeg',
      });
      if (!ingested.ok) continue;
      assetHashes.push(ingested.value.hash);
      blocks.push(
        `![画面预览 ${formatVideoTimestamp(sec)}](${formatBlobUri(ingested.value.hash)})\n\n${formatVideoTimestampLink(sec)}`,
      );
    } finally {
      await rm(framePath, { force: true }).catch(() => undefined);
    }
  }

  if (blocks.length === 0) {
    return { sectionMd: '', assetHashes: [] };
  }
  return {
    sectionMd: `## 画面预览\n\n${blocks.join('\n\n')}`,
    assetHashes,
  };
}
