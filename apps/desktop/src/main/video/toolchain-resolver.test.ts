import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolchainResolver } from './toolchain-resolver.js';

async function touch(filePath: string): Promise<void> {
  await mkdir(join(filePath, '..'), { recursive: true });
  await writeFile(filePath, '#!/bin/sh\necho ok\n', 'utf8');
}

describe('ToolchainResolver', () => {
  let rootDir = '';

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'clipopo-toolchain-'));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it('resolves tools with override > user_data > bundled > path precedence', async () => {
    const overrideFile = join(rootDir, 'override', 'ffmpeg.exe');
    const userDataBin = join(rootDir, 'user-bin');
    const bundledBin = join(rootDir, 'bundled-bin');
    const pathDir = join(rootDir, 'sys-path');

    await touch(overrideFile);
    await touch(join(userDataBin, 'ffmpeg.exe'));
    await touch(join(bundledBin, 'ffmpeg.exe'));
    await touch(join(pathDir, 'ffmpeg.exe'));

    await touch(join(userDataBin, 'ffprobe.exe'));
    await touch(join(bundledBin, 'ffprobe.exe'));

    await touch(join(bundledBin, 'yt-dlp.exe'));
    await touch(join(pathDir, 'yt-dlp.exe'));

    await touch(join(pathDir, 'deno.exe'));

    const resolver = new ToolchainResolver({
      userDataBinDir: userDataBin,
      bundledBinDir: bundledBin,
      getUserOverrides: () => ({ ffmpeg: overrideFile }),
      pathEnv: pathDir,
      platform: 'win32',
      runVersionProbe: (tool) => Promise.resolve(`${tool} 1.0.0`),
    });

    const all = await resolver.probeAll();
    expect(all.ffmpeg).toMatchObject({
      tool: 'ffmpeg',
      ready: true,
      source: 'override',
      path: overrideFile,
      version: 'ffmpeg 1.0.0',
    });
    expect(all.ffprobe).toMatchObject({
      tool: 'ffprobe',
      ready: true,
      source: 'user_data',
      path: join(userDataBin, 'ffprobe.exe'),
    });
    expect(all.ytdlp).toMatchObject({
      tool: 'yt-dlp',
      ready: true,
      source: 'bundled',
      path: join(bundledBin, 'yt-dlp.exe'),
    });
    expect(all.jsRuntime).toMatchObject({
      tool: 'js-runtime',
      ready: true,
      source: 'path',
      path: join(pathDir, 'deno.exe'),
    });
  });

  it('flags installed binaries that cannot run and preserves their path for diagnosis', async () => {
    const path = join(rootDir, 'ffmpeg');
    await touch(path);
    const resolver = new ToolchainResolver({
      userDataBinDir: '',
      bundledBinDir: rootDir,
      platform: 'darwin',
      pathEnv: '',
      runVersionProbe: () => Promise.reject(new Error('wrong architecture')),
    });
    expect(await resolver.probeTool('ffmpeg')).toEqual({
      tool: 'ffmpeg',
      ready: false,
      source: 'bundled',
      path,
    });
    expect(await resolver.isToolReady('ffmpeg')).toBe(false);
  });

  it('reports missing status and NOT_FOUND error when absent', async () => {
    const resolver = new ToolchainResolver({
      userDataBinDir: join(rootDir, 'empty-user'),
      bundledBinDir: join(rootDir, 'empty-bundled'),
      pathEnv: '',
      platform: 'darwin',
    });

    const res = await resolver.resolveToolPath('yt-dlp');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('NOT_FOUND');
    }

    const probe = await resolver.probeTool('yt-dlp');
    expect(probe).toEqual({
      tool: 'yt-dlp',
      ready: false,
      source: 'missing',
    });
  });
});
