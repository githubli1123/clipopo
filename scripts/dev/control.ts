import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';

// The socket belongs to this checkout. No PID files or commands sent to arbitrary processes.
export function controlPath(root: string) {
  if (process.platform === 'win32') {
    const id = createHash('sha256').update(root).digest('hex').slice(0, 24);
    return '\\\\.\\pipe\\clipopo-dev-' + id;
  }
  const dir = join(root, 'tmp/dev');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, 'control.sock');
}

export async function listenForStop(path: string, stop: () => Promise<boolean>) {
  const listener = createServer((socket) => {
    socket.on('error', (err) => console.warn('停止命令已断开', err.message));
    socket.setTimeout(5000, () => socket.destroy());
    socket.once('data', (data: Buffer) => {
      if (data.toString() !== 'stop') {
        socket.end('invalid');
        return;
      }
      socket.setTimeout(0);
      void stop().then((ok) => socket.end(ok ? 'done' : 'failed'));
    });
  });
  listener.listen(path);
  try {
    await once(listener, 'listening');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      throw new Error('此项目已有 pnpm dev 在运行。请先用 pnpm dev:stop 停止。', { cause: error });
    }
    throw error;
  }
  return listener;
}

export async function requestStop(path: string) {
  const socket = createConnection(path);
  try {
    await once(socket, 'connect');
    let reply = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      reply += chunk;
    });
    socket.write('stop');
    await once(socket, 'end');
    if (reply !== 'done') throw new Error('停止未完成，请查看 pnpm dev 的终端。');
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  } finally {
    socket.destroy();
  }
}
