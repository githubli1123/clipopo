import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { createAppError, err, ok } from '@clipopo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalStore } from '../db/local-store.js';
import type { MdMirrorService } from '../mirror/md-mirror.js';
import { CasBlobStore } from '../storage/cas-blob-store.js';
import type { FfmpegService } from './ffmpeg-service.js';
import { LocalVideoImporter } from './local-video-importer.js';

function createNoopLogger(): LoggerPort {
  const logger: LoggerPort = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    fatal: () => undefined,
    child: () => logger,
  };
  return logger;
}

describe('LocalVideoImporter', () => {
  let rootDir = '';
  let localStore: LocalStore;
  let casStore: CasBlobStore;
  let mdMirror: MdMirrorService;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'clipopo-video-import-'));
    localStore = new LocalStore(':memory:');
    casStore = new CasBlobStore(join(rootDir, 'blobs'), localStore);
    mdMirror = { syncDocument: vi.fn().mockResolvedValue(undefined) } as unknown as MdMirrorService;
  });

  afterEach(async () => {
    localStore.close();
    await rm(rootDir, { recursive: true, force: true });
  });

  it('streams local video into CAS, extracts cover frame, and creates video_note', async () => {
    const videoFile = join(rootDir, 'demo-talk.mp4');
    await writeFile(videoFile, Buffer.from('fake-mp4-video-content'));

    const ffmpegService = {
      probeMedia: vi.fn().mockResolvedValue(
        ok({
          durationSec: 125.4,
          width: 1920,
          height: 1080,
          hasVideo: true,
          hasAudio: true,
        }),
      ),
      extractCoverFrame: vi.fn().mockImplementation(async (_inPath: string, outPath: string) => {
        await writeFile(outPath, Buffer.from('fake-jpeg-cover'));
        return ok(outPath);
      }),
    } as unknown as FfmpegService;

    const onDocumentChanged = vi.fn();
    const importer = new LocalVideoImporter({
      localStore,
      casStore,
      mdMirror,
      ffmpegService,
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
      onDocumentChanged,
    });

    const res = await importer.importLocalFile({
      taskId: 'job-1',
      filePath: videoFile,
      syncPolicy: 'cloud_sync',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.value.kind).toBe('video_note');
    expect(res.value.title).toBe('demo-talk');
    expect(res.value.clipRule).toBe('video:local');
    expect(res.value.contentMd).toContain('![demo-talk](media://v1)');
    expect(res.value.contentMd).toContain('时长：02:05');
    expect(res.value.mediaManifest).toHaveLength(1);
    const asset = res.value.mediaManifest[0];
    expect(asset?.kind).toBe('video');
    expect(asset?.status).toBe('local');
    expect(asset?.archiveState).toBe('archived');
    expect(asset?.durationSec).toBe(125.4);
    expect(asset?.width).toBe(1920);
    expect(asset?.blobHash).toBeTruthy();
    expect(asset?.posterBlobHash).toBeTruthy();
    expect(res.value.assetHashes).toHaveLength(2);
    expect(onDocumentChanged).toHaveBeenCalledTimes(1);
  });

  it('degrades gracefully when ffprobe and ffmpeg are unavailable', async () => {
    const videoFile = join(rootDir, 'raw-clip.webm');
    await writeFile(videoFile, Buffer.from('fake-webm-bytes'));

    const ffmpegService = {
      probeMedia: vi.fn().mockResolvedValue(err(createAppError('NOT_FOUND', 'no ffprobe'))),
      extractCoverFrame: vi.fn().mockResolvedValue(err(createAppError('NOT_FOUND', 'no ffmpeg'))),
    } as unknown as FfmpegService;

    const importer = new LocalVideoImporter({
      localStore,
      casStore,
      mdMirror,
      ffmpegService,
      logger: createNoopLogger(),
      tempDir: join(rootDir, 'tmp'),
    });

    const res = await importer.importLocalFile({
      taskId: 'job-2',
      filePath: videoFile,
      syncPolicy: 'local_only',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.kind).toBe('video_note');
    expect(res.value.mediaManifest[0]?.blobHash).toBeTruthy();
    expect(res.value.mediaManifest[0]?.posterBlobHash).toBeNull();
    expect(res.value.assetHashes).toHaveLength(1);
  });

  it('rejects unsupported non-media file extensions', async () => {
    const txtFile = join(rootDir, 'notes.txt');
    await writeFile(txtFile, 'not a video');

    const ffmpegService = {
      probeMedia: vi.fn(),
      extractCoverFrame: vi.fn(),
    } as unknown as FfmpegService;

    const importer = new LocalVideoImporter({
      localStore,
      casStore,
      mdMirror,
      ffmpegService,
      logger: createNoopLogger(),
    });

    const res = await importer.importLocalFile({ taskId: 'job-3', filePath: txtFile });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('INVALID_INPUT');
    }
  });
});
