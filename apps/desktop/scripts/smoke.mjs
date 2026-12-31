import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { projectTmp } from '../../../scripts/project-tmp.mjs';
import { join } from 'node:path';
import { setTimeout, clearTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { desktop, host } from './tools.mjs';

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

const dir = await mkdtemp(join(await realpath(projectTmp('desktop')), 'smoke-'));
try {
  const archive = join(desktop, 'dist', 'Clipopo-' + host + '.zip');
  const mac = process.platform === 'darwin';
  if (mac) {
    execFileSync('ditto', ['-x', '-k', archive, dir]);
    execFileSync('codesign', ['--verify', '--deep', '--strict', join(dir, 'Clipopo.app')]);
  } else {
    execFileSync('tar', ['-xf', archive, '-C', dir]);
  }
  const app = mac ? 'Clipopo.app/Contents/MacOS/Clipopo' : 'Clipopo.exe';
  await checkStartup(join(dir, app), join(dir, 'test-profile'));
  console.log('Packaged desktop started successfully on', host);
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
