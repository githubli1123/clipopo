import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';

export const desktop = resolve(import.meta.dirname, '..');
export const host = process.platform + '-' + process.arch;
export const cache = join(desktop, '.cache');
export const dist = join(desktop, 'dist');
export const updates = join(dist, 'updates');
export const installers = join(dist, 'installers');

export const installerNames = {
  'darwin-arm64': 'Clipopo-mac-arm64.dmg',
  'darwin-x64': 'Clipopo-mac-x64.dmg',
  'win32-x64': 'Clipopo-windows-x64.exe',
};
export const targets = Object.keys(installerNames);

// The updater and COS use the original platform identifiers.
export function archiveName(target) {
  return 'Clipopo-' + target + '.zip';
}

export async function hashFileSha256(path) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

export async function savePackages(stage, target, output = dist) {
  const installer = installerNames[target];
  const archive = archiveName(target);
  const installerDir = join(output, 'installers');
  const updateDir = join(output, 'updates');
  await mkdir(installerDir, { recursive: true });
  await mkdir(updateDir, { recursive: true });

  // Hash the staged pair before replacing either file. Keep other targets in the list.
  const lines = [];
  for (const platform of targets) {
    for (const name of [installerNames[platform], archiveName(platform)]) {
      const relative = name.endsWith('.zip') ? name : '../installers/' + name;
      const file = platform === target ? join(stage, name) : join(updateDir, relative);
      if (platform !== target && !existsSync(file)) continue;
      lines.push((await hashFileSha256(file)) + '  ' + relative);
    }
  }
  const sums = 'SHA256SUMS.txt';
  await writeFile(join(stage, sums), lines.join('\n') + '\n');
  for (const [name, dir] of [
    [installer, installerDir],
    [archive, updateDir],
    [sums, updateDir],
  ]) {
    await rename(join(stage, name), join(dir, name));
    console.info('Created', join(dir, name));
  }
}
