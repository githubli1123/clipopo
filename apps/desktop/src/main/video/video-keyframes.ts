import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { formatBlobUri, formatVideoTimestamp, formatVideoTimestampLink } from '@clipopo/shared';
import type { VideoJobStage } from '../../shared/ipc.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { FfmpegService } from './ffmpeg-service.js';

export interface KeyframeDeps {
  readonly casStore: Pick<CasBlobStore, 'ingest'>;
  readonly ffmpegService: Pick<FfmpegService, 'extractKeyframeAt'>;
  readonly tempDir: string;
}

export function previewTimestamps(durationSec: number) {
  const count = durationSec < 300 ? 4 : durationSec < 900 ? 5 : 6;
  const start = durationSec * 0.1;
  const end = durationSec * 0.9;
  const step = count > 1 ? (end - start) / (count - 1) : 0;
  const timestamps = Array.from({ length: count }, (_, idx) => Math.floor(start + step * idx));

  return [...new Set(timestamps)];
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
): Promise<{ readonly sectionMd: string; readonly frames: { hash: string; startSec: number }[] }> {
  if (!Number.isFinite(params.durationSec) || params.durationSec <= 0) {
    return { sectionMd: '', frames: [] };
  }
  const timestamps = previewTimestamps(params.durationSec);
  params.onProgress?.('screenshotting', `正在生成 ${String(timestamps.length)} 张视频画面预览...`);
  await mkdir(deps.tempDir, { recursive: true });
  const blocks: string[] = [];
  const frames: { hash: string; startSec: number }[] = [];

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
      frames.push({ hash: ingested.value.hash, startSec: sec });
      blocks.push(
        `![画面预览 ${formatVideoTimestamp(sec)}](${formatBlobUri(ingested.value.hash)})\n\n${formatVideoTimestampLink(sec)}`,
      );
    } finally {
      await rm(framePath, { force: true }).catch(() => undefined);
    }
  }

  if (blocks.length === 0) {
    return { sectionMd: '', frames: [] };
  }
  return {
    sectionMd: `## 画面预览\n\n${blocks.join('\n\n')}`,
    frames,
  };
}
