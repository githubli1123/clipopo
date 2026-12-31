import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { statSync } from 'node:fs';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { controlPath, listenForStop, requestStop } from './control.ts';
import { developmentSettings, ensureDevelopmentFile, workspace } from './env.ts';
import { localPostgres } from './database.ts';
import { run, startService, stopService } from './processes.ts';

async function checkPort(host: string, port: number) {
  const probe = createServer();
  probe.listen(port, host);
  try {
    await once(probe, 'listening');
  } catch (error) {
    throw new Error('后端无法监听 ' + host + ':' + port + '。' + String(error), { cause: error });
  }
  probe.close();
  await once(probe, 'close');
}

async function checkBackend(url: string) {
  const response = await fetch(url + '/ready', {
    signal: AbortSignal.timeout(1500),
    redirect: 'error',
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const body = (await response.json()) as {
    ok?: boolean;
    value?: { status?: string; database?: string };
  };
  return body.ok === true && body.value?.status === 'ready' && body.value.database === 'ok';
}

async function waitFor(
  label: string,
  check: () => boolean | Promise<boolean>,
  signal: AbortSignal,
) {
  const deadline = Date.now() + 30_000;
  let reason = '';
  while (!signal.aborted) {
    try {
      if (await check()) return;
    } catch (error) {
      reason = String(error);
    }
    if (Date.now() >= deadline) throw new Error(label + ' 等待超时。' + reason);
    await sleep(250);
  }
}

function report(error: unknown) {
  process.exitCode = 1;
  console.error(error instanceof Error ? error.message : String(error));
}

async function start(path: string) {
  const shutdown = new AbortController();
  const { signal } = shutdown;
  const finished = Promise.withResolvers<boolean>();
  const stop = (failure?: Error) => {
    if (signal.aborted) return;
    if (failure) report(failure);
    shutdown.abort();
  };
  const listener = await listenForStop(path, () => {
    stop();
    return finished.promise;
  });
  for (const action of ['SIGHUP', 'SIGINT', 'SIGTERM']) process.on(action, () => stop());
  const children: ChildProcess[] = [];
  let database: Awaited<ReturnType<typeof localPostgres>> | undefined;
  try {
    if (ensureDevelopmentFile(workspace)) console.info('已从模板创建 .env，生成了独立的开发密钥。');
    const settings = developmentSettings();
    await checkPort(settings.host, settings.port);
    console.info('正在构建开发服务依赖…');
    await run(
      'exec',
      'turbo',
      'run',
      'build',
      '--filter=@clipopo/server^...',
      '--filter=@clipopo/cloud-runner^...',
    );
    if (signal.aborted) return;

    console.info('正在检查 Docker 和本机 PostgreSQL…');
    database = await localPostgres(settings.pgPort);
    await database.start(signal);
    if (signal.aborted) return;
    console.info('正在更新开发库 clipopo_dev 的表结构…');
    await run('--filter', '@clipopo/server', 'db:migrate');
    if (signal.aborted) return;

    console.info('正在启动后端', settings.serverUrl);
    children.push(startService('dev:server', stop));
    await waitFor('后端 /ready', () => checkBackend(settings.serverUrl), signal);
    if (signal.aborted) return;

    console.info('后端和数据库已就绪，正在启动网页抓取服务…');
    const started = Date.now();
    children.push(startService('dev:runner', stop));
    await waitFor(
      '抓取服务心跳',
      () => (statSync(settings.heartbeat, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= started,
      signal,
    );
    if (signal.aborted) return;

    console.info('正在打开开发版桌面。已登录账号沿用保存的服务器，请核对地址。');
    console.info('按 Ctrl+C 或在另一终端运行 pnpm dev:stop 可停止本次服务。');
    children.push(startService('dev:desktop', stop));
    await once(signal, 'abort');
  } catch (error) {
    stop(error instanceof Error ? error : new Error(String(error)));
  } finally {
    console.info('正在停止本次开发服务…');
    const results = await Promise.allSettled(children.map(stopService));
    if (database) {
      try {
        await database.stop();
      } catch (error) {
        results.push({ status: 'rejected', reason: error });
      }
    }
    for (const result of results) if (result.status === 'rejected') report(result.reason);
    listener.close();
    const ok = results.every((result) => result.status === 'fulfilled');
    finished.resolve(ok);
    if (ok) console.info('本次开发服务已停止，数据已保留。');
  }
}

async function main() {
  const path = controlPath(workspace);
  if (process.argv[2] === 'stop') {
    const stopped = await requestStop(path);
    console.info(stopped ? '本次开发服务已停止，数据已保留。' : '这个项目没有运行中的 pnpm dev。');
    return;
  }
  await start(path);
}

main().catch(report);
