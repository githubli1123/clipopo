import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  downloadAndStageUpdate,
  isAllowedDownloadUrl,
  readCachedReadyUpdate,
} from './update-downloader.js';

const noopLogger: LoggerPort = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
  child: () => noopLogger,
};

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'clipopo-updater-dl-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('update-downloader', () => {
  it('validates allowed download URLs strictly', () => {
    expect(
      isAllowedDownloadUrl(
        'https://webclip-1381111088.cos.ap-shanghai.myqcloud.com/releases/0.1.1/a.zip',
        'https://clipopo.gulpwarm.cn',
        false,
      ),
    ).toBe(true);
    expect(
      isAllowedDownloadUrl('https://evil.example.com/a.zip', 'https://clipopo.gulpwarm.cn', false),
    ).toBe(false);
    expect(isAllowedDownloadUrl('http://127.0.0.1:8788/a.zip', 'http://127.0.0.1:8788', true)).toBe(
      true,
    );
    expect(
      isAllowedDownloadUrl('http://127.0.0.1:8788/a.zip', 'http://127.0.0.1:8788', false),
    ).toBe(false);
  });

  it('downloads, refreshes on 403, verifies sha256, extracts, and caches ready.json', async () => {
    const updatesDir = await makeTempDir();
    const payload = Buffer.from('fake-zip-archive-bytes-for-test');
    const sha256 = createHash('sha256').update(payload).digest('hex');

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('expired', { status: 403 }))
      .mockResolvedValueOnce(new Response(payload, { status: 200 }));
    const refreshUrl = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValue('https://webclip-1381111088.cos.ap-shanghai.myqcloud.com/fresh.zip');

    const record = await downloadAndStageUpdate({
      updatesDir,
      version: '0.1.1',
      notes: 'Bug fixes',
      target: 'darwin-arm64',
      asset: { key: 'releases/0.1.1/Clipopo-darwin-arm64.zip', sha256, size: payload.byteLength },
      initialUrl: 'https://webclip-1381111088.cos.ap-shanghai.myqcloud.com/expired.zip',
      updateServerUrl: 'https://clipopo.gulpwarm.cn',
      allowInsecureLocalHttp: false,
      refreshUrl,
      logger: noopLogger,
      fetchImpl: fetchMock,
      extractArchive: async (_zipPath, unpackedDir) => {
        const entry = join(unpackedDir, 'Clipopo.app', 'Contents', 'MacOS', 'Clipopo');
        await mkdir(dirname(entry), { recursive: true });
        await writeFile(entry, 'bin');
      },
    });

    expect(refreshUrl).toHaveBeenCalledTimes(1);
    expect(record.version).toBe('0.1.1');
    const cached = await readCachedReadyUpdate(updatesDir, 'darwin-arm64');
    expect(cached?.version).toBe('0.1.1');
    expect(cached?.notes).toBe('Bug fixes');
  });

  it('rejects archives whose sha256 does not match the signed manifest', async () => {
    const updatesDir = await makeTempDir();
    const payload = Buffer.from('corrupted-payload');
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(payload));

    await expect(
      downloadAndStageUpdate({
        updatesDir,
        version: '0.1.2',
        notes: '',
        target: 'darwin-arm64',
        asset: {
          key: 'releases/0.1.2/Clipopo-darwin-arm64.zip',
          sha256: '0'.repeat(64),
          size: payload.byteLength,
        },
        initialUrl: 'https://webclip-1381111088.cos.ap-shanghai.myqcloud.com/bad.zip',
        updateServerUrl: 'https://clipopo.gulpwarm.cn',
        allowInsecureLocalHttp: false,
        refreshUrl: () => Promise.resolve(null),
        logger: noopLogger,
        fetchImpl: fetchMock,
        retryDelayMs: 0,
        extractArchive: () => Promise.resolve(undefined),
      }),
    ).rejects.toThrow(/SHA-256/i);
  });

  it('resumes with HTTP Range after a partial download error and verifies sha256', async () => {
    const updatesDir = await makeTempDir();
    const payload = Buffer.from('0123456789abcdef-complete-archive');
    const firstChunk = payload.subarray(0, 10);
    const remainingChunk = payload.subarray(10);
    const sha256 = createHash('sha256').update(payload).digest('hex');

    let sentFirst = false;
    const firstStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sentFirst) {
          sentFirst = true;
          controller.enqueue(firstChunk);
          return;
        }
        controller.error(new Error('network reset'));
      },
    });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(firstStream, { status: 200 }))
      .mockImplementationOnce((_input, init) => {
        const headers = new Headers(init?.headers);
        expect(headers.get('Range')).toBe(`bytes=${String(firstChunk.byteLength)}-`);
        return Promise.resolve(new Response(remainingChunk, { status: 206 }));
      });

    const progressEvents: number[] = [];
    const phases: string[] = [];
    const record = await downloadAndStageUpdate({
      updatesDir,
      version: '0.1.3',
      notes: 'Resumed update',
      target: 'win32-x64',
      asset: { key: 'releases/0.1.3/Clipopo-win32-x64.zip', sha256, size: payload.byteLength },
      initialUrl: 'https://webclip-1381111088.cos.ap-shanghai.myqcloud.com/win.zip',
      updateServerUrl: 'https://clipopo.gulpwarm.cn',
      allowInsecureLocalHttp: false,
      refreshUrl: () => Promise.resolve(null),
      logger: noopLogger,
      fetchImpl: fetchMock,
      retryDelayMs: 0,
      onDownloadProgress: (transferred) => progressEvents.push(transferred),
      onPhaseChange: (phase) => phases.push(phase),
      extractArchive: async (_zipPath, unpackedDir) => {
        const entry = join(unpackedDir, 'Clipopo.exe');
        await mkdir(dirname(entry), { recursive: true });
        await writeFile(entry, 'exe');
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(record.version).toBe('0.1.3');
    expect(progressEvents[0]).toBe(0);
    expect(progressEvents.at(-1)).toBe(payload.byteLength);
    expect(phases).toEqual(['verifying', 'extracting']);
  });
});
