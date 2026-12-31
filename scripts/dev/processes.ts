import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const windows = process.platform === 'win32';
const command = promisify(execFile);

function pnpm(args: string[]) {
  // cmd.exe treats the caret in Turbo dependency filters as an escape.
  const argv = windows ? args.map((arg) => (arg.includes('^') ? '"' + arg + '"' : arg)) : args;
  return spawn('pnpm', argv, {
    shell: windows,
    detached: !windows,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
}

export async function run(...args: string[]) {
  const child = pnpm(args);
  await once(child, 'exit');
  if (child.exitCode !== 0) throw new Error('命令失败：pnpm ' + args.join(' '));
}

export function startService(name: string, stop: (failure?: Error) => void) {
  const child = pnpm(['--silent', name]);
  child.once('error', stop);
  child.once('exit', (code, signal) => {
    if (name === 'dev:desktop' && code === 0) stop();
    else stop(new Error(name + ' 已退出，退出状态 ' + String(signal ?? code)));
  });
  return child;
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0) {
  try {
    return process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

export async function stopService(child: ChildProcess) {
  const pid = child.pid;
  if (!pid) return;
  if (windows) {
    if (child.exitCode === null && child.signalCode === null) {
      await command('taskkill', ['/pid', String(pid), '/T', '/F']);
    }
    return;
  }
  if (!signalGroup(pid, 'SIGTERM')) return;
  const deadline = Date.now() + 11_000;
  while (signalGroup(pid, 0)) {
    if (Date.now() >= deadline) {
      console.warn('开发进程退出超时，强制结束进程组', pid);
      signalGroup(pid, 'SIGKILL');
      return;
    }
    await sleep(100);
  }
}
