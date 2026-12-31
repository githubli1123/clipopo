import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const command = promisify(execFile);

async function docker(...args: string[]) {
  const { stdout } = await command('docker', args, { timeout: 120_000 });
  return stdout.trim();
}

export async function localPostgres(pgPort: string) {
  const endpoint = await docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}');
  if (!endpoint.startsWith('unix://') && !endpoint.startsWith('npipe://')) {
    throw new Error('pnpm dev 只管理本机 Docker，请先切换到本机 Docker 上下文。');
  }
  // Keep using this engine if the active Docker context changes while the app runs.
  const compose = (...args: string[]) =>
    docker(
      '--host',
      endpoint,
      'compose',
      '--env-file',
      '.env',
      '-f',
      'docker-compose.yml',
      ...args,
    );
  const runningContainer = () => compose('ps', '--status', 'running', '-q', 'postgres');
  let ownedContainer = '';

  return {
    async start(signal: AbortSignal) {
      const running = await runningContainer();
      if (signal.aborted) return;
      try {
        await compose(
          'up',
          '-d',
          '--wait',
          '--wait-timeout',
          '45',
          ...(running ? ['--no-recreate'] : []),
          'postgres',
        );
      } finally {
        if (!running) ownedContainer = await runningContainer();
      }
      if (signal.aborted) return;
      const address = await compose('port', 'postgres', '5432');
      if (address !== '127.0.0.1:' + pgPort) {
        throw new Error(
          '数据库端口与本机开发配置不符，请核对 docker compose ps 和 CLIPOPO_PG_PORT。',
        );
      }
      const exec = ['exec', '-T', 'postgres'];
      const exists = await compose(
        ...exec,
        'psql',
        '-U',
        'clipopo',
        '-d',
        'postgres',
        '-Atc',
        "SELECT 1 FROM pg_database WHERE datname = 'clipopo_dev'",
      );
      if (exists === '') {
        console.info('在现有数据卷中新建 clipopo_dev，保留其他数据库。');
        await compose(...exec, 'createdb', '-U', 'clipopo', 'clipopo_dev');
      }
    },
    async stop() {
      if (ownedContainer) await docker('--host', endpoint, 'stop', ownedContainer);
    },
  };
}
