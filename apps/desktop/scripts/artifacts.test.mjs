import { hash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import {
  archiveName,
  cache,
  desktop,
  installerNames,
  savePackages,
  targets,
} from './artifacts.mjs';
import { releaseDir } from './release-manifest.mjs';
import tools from './tools.lock.json' with { type: 'json' };

async function workspace() {
  const stage = await mkdtemp(join(tmpdir(), 'packages-'));
  onTestFinished(() => rm(stage, { recursive: true, force: true }));
  return { stage, output: join(stage, 'dist') };
}

test('release scripts use the update directory unless an explicit archive directory is supplied', () => {
  expect(cache).toBe(join(desktop, '.cache'));
  expect(releaseDir({})).toBe(join(desktop, 'dist', 'updates'));
  const custom = join(desktop, 'archived');
  expect(releaseDir({ dir: custom })).toBe(custom);
  expect(new Set(targets)).toEqual(new Set(Object.keys(tools)));
});

test('packaging one target at a time keeps installers separate and refreshes all checksums', async () => {
  const { stage, output } = await workspace();
  const sums = new Map();
  for (const target of [...targets, 'win32-x64']) {
    const installer = installerNames[target];
    const archive = 'Clipopo-' + target + '.zip';
    expect(archiveName(target)).toBe(archive);
    for (const name of [installer, archive]) {
      const data = name + sums.size;
      await writeFile(join(stage, name), data);
      sums.set(name === installer ? '../installers/' + name : name, hash('sha256', data));
    }
    await savePackages(stage, target, output);
    const list = await readFile(join(output, 'updates', 'SHA256SUMS.txt'), 'utf8');
    expect(list.trim().split('\n').sort()).toEqual(
      [...sums].map(([name, digest]) => digest + '  ' + name).sort(),
    );
  }
  expect((await readdir(output)).sort()).toEqual(['installers', 'updates']);
  expect((await readdir(join(output, 'installers'))).sort()).toEqual([
    'Clipopo-mac-arm64.dmg',
    'Clipopo-mac-x64.dmg',
    'Clipopo-windows-x64.exe',
  ]);
  expect((await readdir(join(output, 'updates'))).sort()).toEqual([
    'Clipopo-darwin-arm64.zip',
    'Clipopo-darwin-x64.zip',
    'Clipopo-win32-x64.zip',
    'SHA256SUMS.txt',
  ]);
});

test('incomplete builds leave the previous installer and update intact', async () => {
  const { stage, output } = await workspace();
  const target = 'win32-x64';
  const installer = installerNames[target];
  const archive = archiveName(target);
  await writeFile(join(stage, installer), 'setup');
  await writeFile(join(stage, archive), 'zip');
  await savePackages(stage, target, output);
  await writeFile(join(stage, archive), 'unfinished');
  await expect(savePackages(stage, target, output)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(output, 'installers', installer), 'utf8')).toBe('setup');
  expect(await readFile(join(output, 'updates', archive), 'utf8')).toBe('zip');
});
