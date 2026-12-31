import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readlink, realpath, rm } from 'node:fs/promises';
import { projectTmp } from '../../../scripts/project-tmp.mjs';
import { join } from 'node:path';
import { setTimeout, clearTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { archiveName, host, installerNames, installers, updates } from './artifacts.mjs';

// Exercise the production entry point, sandboxed preload, renderer and SQLite using a fresh profile.
async function checkStartup(executable, profile) {
  const child = spawn(executable, ['--user-data-dir=' + profile], { stdio: 'inherit' });
  const closed = once(child, 'close');
  try {
    const log = join(profile, 'Clipopo Workspace', 'logs', 'clipopo.log');
    const expected = ['clipopo:auth:get-session', 'clipopo:auth:list-profiles'];
    for (let attempt = 0; attempt < 120; attempt++) {
      await delay(250);
      if (child.exitCode !== null) throw new Error('Desktop exited during startup');
      const lines = await readFile(log, 'utf8').catch(() => '');
      const completed = lines.split('\n').filter((line) => line.includes('"ipc completed"'));
      if (expected.every((channel) => completed.some((line) => line.includes(channel)))) return;
    }
    throw new Error('Desktop did not finish loading the sign-in page and account list');
  } finally {
    child.kill();
    const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
    try {
      await closed;
    } finally {
      clearTimeout(timeout);
    }
  }
}

async function checkMacApp(dir) {
  const app = join(dir, 'Clipopo.app');
  execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
  await checkStartup(join(app, 'Contents/MacOS/Clipopo'), join(dir, 'test-profile'));
}

async function checkDiskImage(image, dir) {
  const mount = join(dir, 'volume');
  const installed = join(dir, 'Applications');
  execFileSync('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, image]);
  try {
    if ((await readlink(join(mount, 'Applications'))) !== '/Applications') {
      throw new Error('Disk image has no valid Applications shortcut');
    }
    execFileSync('ditto', [join(mount, 'Clipopo.app'), join(installed, 'Clipopo.app')]);
  } finally {
    execFileSync('hdiutil', ['detach', mount]);
  }
  await checkMacApp(installed);
  console.log('DMG installation started successfully on', host);
}

async function checkPackages(dir) {
  const archive = join(updates, archiveName(host));
  const mac = process.platform === 'darwin';
  if (mac) {
    execFileSync('ditto', ['-x', '-k', archive, dir]);
    await checkMacApp(dir);
  } else {
    execFileSync('tar', ['-xf', archive, '-C', dir]);
    await checkStartup(join(dir, 'Clipopo.exe'), join(dir, 'test-profile'));
  }
  console.log('ZIP started successfully on', host);
  if (mac) await checkDiskImage(join(installers, installerNames[host]), dir);
}

const dir = await mkdtemp(join(await realpath(projectTmp('desktop')), 'smoke-'));
try {
  if (process.platform === 'win32' && process.argv[2] === '--installed') {
    await checkStartup(process.argv[3], join(dir, 'test-profile'));
    console.log('NSIS installation started successfully on', host);
  } else {
    await checkPackages(dir);
  }
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
