import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rename, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { getChildProcessBaseEnv } from '../src/main/env.ts';
import { cache, desktop, host } from './tools.mjs';

async function createDiskImage(bundle, tmp, output) {
  const source = join(tmp, 'dmg');
  await mkdir(source);
  execFileSync('ditto', [join(bundle, 'Clipopo.app'), join(source, 'Clipopo.app')]);
  await symlink('/Applications', join(source, 'Applications'));
  execFileSync(
    'hdiutil',
    [
      'create',
      '-volname',
      'Clipopo',
      '-fs',
      'HFS+',
      '-format',
      'UDZO',
      '-srcfolder',
      source,
      output,
    ],
    { stdio: 'inherit' },
  );
  execFileSync('hdiutil', ['verify', output], { stdio: 'inherit' });
}

function createWindowsSetup(bundle, version, output) {
  const numeric = /^(\d+\.\d+\.\d+)(?:-[\w.-]+)?$/.exec(version);
  if (!numeric) throw new Error('Invalid installer version: ' + version);
  const option = process.platform === 'win32' ? '/' : '-';
  const nsis = join(cache, 'nsis', host);
  const compiler = join(nsis, 'bin', 'makensis');
  const useCached = process.platform === 'darwin' && existsSync(compiler);
  const args = [
    'WX',
    'V3',
    'DVERSION=' + version,
    'DFILEVERSION=' + numeric[1] + '.0',
    'DPAYLOAD=' + bundle,
    'DOUTPUT=' + output,
  ];
  execFileSync(
    useCached ? compiler : 'makensis',
    [
      option + 'INPUTCHARSET',
      'UTF8',
      ...args.map((arg) => option + arg),
      join(import.meta.dirname, 'windows.nsi'),
    ],
    {
      stdio: 'inherit',
      env: useCached
        ? { ...getChildProcessBaseEnv(), NSISDIR: join(nsis, 'share', 'nsis') }
        : undefined,
    },
  );
}

export async function buildInstaller({ bundle, target, version, tmp }) {
  const windows = target === 'win32-x64';
  const name = 'Clipopo-' + target + (windows ? '-Setup.exe' : '.dmg');
  const output = join(tmp, name);
  if (windows) createWindowsSetup(bundle, version, output);
  else await createDiskImage(bundle, tmp, output);
  const destination = join(desktop, 'dist', name);
  await rename(output, destination);
  console.info('Created', destination);
}
