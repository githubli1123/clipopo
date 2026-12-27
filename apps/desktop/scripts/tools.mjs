import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import tools from './tools.lock.json' with { type: 'json' };

export const desktop = resolve(import.meta.dirname, '..');
export const cache = join(desktop, 'dist', 'cache');
export const host = process.platform + '-' + process.arch;

async function valid(path, expected) {
  const info = await lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!info?.isFile()) return false;
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex') === expected;
}

export async function download(url, expected) {
  const file = join(cache, basename(url));
  if (await valid(file, expected)) return file;
  await mkdir(cache, { recursive: true });
  const tmp = await mkdtemp(join(cache, 'fetch-'));
  try {
    const part = join(tmp, 'download');
    console.log('Downloading', url);
    execFileSync(
      'curl',
      [
        '--fail',
        '--location',
        '--proto',
        '=https',
        '--retry',
        '2',
        '--connect-timeout',
        '12',
        '--max-time',
        '300',
        '--output',
        part,
        url,
      ],
      { stdio: 'inherit' },
    );
    if (!(await valid(part, expected))) throw new Error('SHA-256 mismatch: ' + url);
    await rename(part, file);
    return file;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

async function install(dir, name, entry) {
  const out = join(dir, name);
  if (await valid(out, entry.binary)) {
    if (!name.endsWith('.exe')) await chmod(out, 0o755);
    return;
  }
  const file = await download(entry.url, entry.sha256);
  const tmp = await mkdtemp(join(dir, '.install-'));
  try {
    const bin = join(tmp, name);
    if (file.endsWith('.gz')) {
      await pipeline(createReadStream(file), createGunzip(), createWriteStream(bin));
    } else if (file.endsWith('.zip')) {
      execFileSync('tar', ['-xf', file, '-C', tmp, name]);
    } else {
      await copyFile(file, bin);
    }
    if (!(await valid(bin, entry.binary))) throw new Error('Invalid executable: ' + name);
    if (!name.endsWith('.exe')) await chmod(bin, 0o755);
    await rename(bin, out);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

function verifyVideoPipeline(dir) {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const opts = { timeout: 15000, windowsHide: true };
  const video = execFileSync(
    join(dir, 'ffmpeg' + suffix),
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=96x64:rate=1:duration=1',
      '-c:v',
      'mpeg4',
      '-f',
      'matroska',
      'pipe:1',
    ],
    opts,
  );
  const codec = execFileSync(
    join(dir, 'ffprobe' + suffix),
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name',
      '-of',
      'csv=p=0',
      'pipe:0',
    ],
    { ...opts, input: video, encoding: 'utf8' },
  ).trim();
  if (codec !== 'mpeg4') throw new Error('FFmpeg / FFprobe smoke test failed');
  console.log('Video encode and probe succeeded');
}

export async function verifyTools(target, dir) {
  for (const [name, entry] of Object.entries(tools[target])) {
    const file = join(dir, name);
    if (!(await valid(file, entry.binary))) throw new Error('Invalid packaged tool: ' + file);
    if (target === host) {
      const args = [name.startsWith('ff') ? '-version' : '--version'];
      const line = execFileSync(file, args, {
        encoding: 'utf8',
        timeout: 60000,
        windowsHide: true,
      }).split(/\r?\n/)[0];
      if (!line) throw new Error('Version probe failed: ' + name);
      console.log(name, line);
    }
  }
  if (target === host) verifyVideoPipeline(dir);
}

export async function prepareTools(target) {
  if (!Object.hasOwn(tools, target)) throw new Error('Unsupported desktop target: ' + target);
  const dir = join(desktop, 'resources', 'bin', target);
  await mkdir(dir, { recursive: true });
  for (const [name, entry] of Object.entries(tools[target])) await install(dir, name, entry);
  return dir;
}

if (import.meta.main) {
  const dev = process.argv[2] === '--dev';
  const target = dev ? host : (process.argv[2] ?? host);
  try {
    const dir = await prepareTools(target);
    if (!dev) await verifyTools(target, dir);
  } catch (error) {
    if (!dev) throw error;
    console.warn(
      '视频工具准备失败，仍可启动桌面端。可运行 pnpm tools:desktop 重试。',
      error.message,
    );
  }
}
