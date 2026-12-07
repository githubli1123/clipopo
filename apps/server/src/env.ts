export interface ServerEnv {
  readonly port: number;
  readonly nodeEnv: string;
}

export function loadServerEnv(): ServerEnv {
  const rawPort = process.env['CLIPOPO_SERVER_PORT'] ?? '8787';
  const parsedPort = Number.parseInt(rawPort, 10);
  const port =
    Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort < 65536 ? parsedPort : 8787;

  return {
    port,
    nodeEnv: process.env['NODE_ENV'] ?? 'development',
  };
}
