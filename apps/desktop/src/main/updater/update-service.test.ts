import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpdateService } from './update-service.js';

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
  const dir = await mkdtemp(join(tmpdir(), 'clipopo-update-svc-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function buildSignedEnvelope(
  version: string,
  archiveBytes: Buffer,
  privKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
) {
  const sha256 = createHash('sha256').update(archiveBytes).digest('hex');
  const manifestRaw = JSON.stringify({
    version,
    releasedAt: '2026-12-27T12:00:00Z',
    notes: 'Release notes for ' + version,
    assets: {
      'darwin-arm64': {
        key: `releases/${version}/Clipopo-darwin-arm64.zip`,
        sha256,
        size: archiveBytes.byteLength,
      },
    },
  });
  const signature = sign(null, Buffer.from(manifestRaw, 'utf8'), privKey).toString('base64');
  return {
    ok: true,
    traceId: 'trace-1',
    value: {
      manifestRaw,
      signature,
      downloadUrls: {
        'darwin-arm64': `https://webclip-1381111088.cos.ap-shanghai.myqcloud.com/releases/${version}/Clipopo-darwin-arm64.zip`,
      },
      expiresAt: '2026-12-27T12:15:00.000Z',
    },
  };
}

describe('UpdateService', () => {
  it('silently downloads a verified update and spawns swap on applyUpdate', async () => {
    const updatesDir = await makeTempDir();
    const pair = generateKeyPairSync('ed25519');
    const pubBase64 = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const archive = Buffer.from('signed-update-zip');

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(buildSignedEnvelope('0.1.1', archive, pair.privateKey)), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(archive, { status: 200 }));

    const preStageUpdate = vi.fn((input: { onProgress?: (c: number, t: number) => void }) => {
      input.onProgress?.(50, 100);
      input.onProgress?.(100, 100);
      return Promise.resolve('/Applications/Clipopo.app.new.12345');
    });
    const spawnSwap = vi.fn().mockResolvedValue(undefined);
    const quitApp = vi.fn();
    const statuses: string[] = [];
    const installStages: (string | null)[] = [];
    const service = new UpdateService({
      enabled: true,
      currentVersion: '0.1.0',
      target: 'darwin-arm64',
      updateServerUrl: 'https://clipopo.gulpwarm.cn',
      updatesDir,
      execPath: '/Applications/Clipopo.app/Contents/MacOS/Clipopo',
      platform: 'darwin',
      pid: 12345,
      logger: noopLogger,
      publicKeys: [pubBase64],
      fetchImpl: fetchMock,
      extractArchive: async (_zip, unpackedDir) => {
        const entry = join(unpackedDir, 'Clipopo.app', 'Contents', 'MacOS', 'Clipopo');
        await mkdir(dirname(entry), { recursive: true });
        await writeFile(entry, 'bin');
      },
      checkWritable: () => Promise.resolve(true),
      preStageUpdate,
      spawnSwap,
      openFolder: vi.fn(),
      quitApp,
      onStatusChange: (next) => {
        statuses.push(next.status);
        if (next.status === 'installing') installStages.push(next.installStage);
      },
    });

    const status = await service.checkAndDownload();
    expect(status.status).toBe('ready');
    expect(status.availableVersion).toBe('0.1.1');
    expect(status.canAutoInstall).toBe(true);
    expect(status.progress).toBe(100);
    expect(statuses).toContain('downloading');
    expect(statuses).toContain('verifying');
    expect(statuses).toContain('extracting');

    const applied = await service.applyUpdate();
    expect(applied.action).toBe('restarting');
    expect(preStageUpdate).toHaveBeenCalledTimes(1);
    expect(installStages).toContain('preparing');
    expect(installStages.at(-1)).toBe('restarting');
    expect(spawnSwap).toHaveBeenCalledWith(
      expect.objectContaining({ preStagedDir: '/Applications/Clipopo.app.new.12345' }),
    );
  });

  it('restores ready status if pre-staging fails during applyUpdate', async () => {
    const updatesDir = await makeTempDir();
    const pair = generateKeyPairSync('ed25519');
    const pubBase64 = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const archive = Buffer.from('prestage-fail-zip');

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(buildSignedEnvelope('0.1.5', archive, pair.privateKey)), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(archive, { status: 200 }));

    const service = new UpdateService({
      enabled: true,
      currentVersion: '0.1.0',
      target: 'darwin-arm64',
      updateServerUrl: 'https://clipopo.gulpwarm.cn',
      updatesDir,
      execPath: '/Applications/Clipopo.app/Contents/MacOS/Clipopo',
      platform: 'darwin',
      pid: 12345,
      logger: noopLogger,
      publicKeys: [pubBase64],
      fetchImpl: fetchMock,
      extractArchive: async (_zip, unpackedDir) => {
        const entry = join(unpackedDir, 'Clipopo.app', 'Contents', 'MacOS', 'Clipopo');
        await mkdir(dirname(entry), { recursive: true });
        await writeFile(entry, 'bin');
      },
      checkWritable: () => Promise.resolve(true),
      preStageUpdate: () => Promise.reject(new Error('disk full')),
      openFolder: vi.fn(),
      quitApp: vi.fn(),
    });

    await service.checkAndDownload();
    await expect(service.applyUpdate()).rejects.toThrow('disk full');
    expect(service.getStatus().status).toBe('ready');
    expect(service.getStatus().installStage).toBeNull();
  });

  it('ignores manifests signed with an untrusted key', async () => {
    const updatesDir = await makeTempDir();
    const trusted = generateKeyPairSync('ed25519');
    const attacker = generateKeyPairSync('ed25519');
    const trustedPub = trusted.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify(buildSignedEnvelope('9.9.9', Buffer.from('evil'), attacker.privateKey)),
          { status: 200 },
        ),
      );

    const service = new UpdateService({
      enabled: true,
      currentVersion: '0.1.0',
      target: 'darwin-arm64',
      updateServerUrl: 'https://clipopo.gulpwarm.cn',
      updatesDir,
      execPath: '/Applications/Clipopo.app/Contents/MacOS/Clipopo',
      platform: 'darwin',
      pid: 12345,
      logger: noopLogger,
      publicKeys: [trustedPub],
      fetchImpl: fetchMock,
      openFolder: vi.fn(),
      quitApp: vi.fn(),
    });

    const status = await service.checkAndDownload();
    expect(status.status).toBe('idle');
    expect(status.availableVersion).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to opening folder when install directory is read-only', async () => {
    const updatesDir = await makeTempDir();
    const pair = generateKeyPairSync('ed25519');
    const pubBase64 = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const archive = Buffer.from('readonly-update-zip');

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(buildSignedEnvelope('0.1.2', archive, pair.privateKey)), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(archive, { status: 200 }));

    const openFolder = vi.fn().mockResolvedValue(undefined);
    const service = new UpdateService({
      enabled: true,
      currentVersion: '0.1.0',
      target: 'darwin-arm64',
      updateServerUrl: 'https://clipopo.gulpwarm.cn',
      updatesDir,
      execPath: '/Volumes/Clipopo/Clipopo.app/Contents/MacOS/Clipopo',
      platform: 'darwin',
      pid: 12345,
      logger: noopLogger,
      publicKeys: [pubBase64],
      fetchImpl: fetchMock,
      extractArchive: async (_zip, unpackedDir) => {
        const entry = join(unpackedDir, 'Clipopo.app', 'Contents', 'MacOS', 'Clipopo');
        await mkdir(dirname(entry), { recursive: true });
        await writeFile(entry, 'bin');
      },
      checkWritable: () => Promise.resolve(false),
      openFolder,
      quitApp: vi.fn(),
    });

    const status = await service.checkAndDownload();
    expect(status.status).toBe('ready');
    expect(status.canAutoInstall).toBe(false);

    const applied = await service.applyUpdate();
    expect(applied.action).toBe('opened_folder');
    expect(openFolder).toHaveBeenCalledTimes(1);
  });

  it('retries with short backoff after a failed check and stops cleanly on dispose', async () => {
    const updatesDir = await makeTempDir();
    const pair = generateKeyPairSync('ed25519');
    const pubBase64 = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const archive = Buffer.from('retried-update-zip');

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify(buildSignedEnvelope('0.1.4', archive, pair.privateKey)), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(archive, { status: 200 }));

    const service = new UpdateService({
      enabled: true,
      currentVersion: '0.1.0',
      target: 'darwin-arm64',
      updateServerUrl: 'https://clipopo.gulpwarm.cn',
      updatesDir,
      execPath: '/Applications/Clipopo.app/Contents/MacOS/Clipopo',
      platform: 'darwin',
      pid: 12345,
      logger: noopLogger,
      publicKeys: [pubBase64],
      fetchImpl: fetchMock,
      retryBackoffMs: [20, 60],
      extractArchive: async (_zip, unpackedDir) => {
        const entry = join(unpackedDir, 'Clipopo.app', 'Contents', 'MacOS', 'Clipopo');
        await mkdir(dirname(entry), { recursive: true });
        await writeFile(entry, 'bin');
      },
      checkWritable: () => Promise.resolve(true),
      openFolder: vi.fn(),
      quitApp: vi.fn(),
    });

    service.start();
    const first = await service.checkAndDownload();
    expect(first.status).toBe('error');

    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
    expect(service.getStatus().status).toBe('ready');
    expect(service.getStatus().availableVersion).toBe('0.1.4');
    service.dispose();
  });
});
