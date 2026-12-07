import { z } from 'zod';

const ServerEnvSchema = z.object({
  CLIPOPO_SERVER_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  NODE_ENV: z.string().min(1).default('development'),
});

export interface ServerEnv {
  readonly port: number;
  readonly nodeEnv: string;
}

function emptyToUndefined(value: string | undefined): string | undefined {
  return value === '' ? undefined : value;
}

export function loadServerEnv(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): ServerEnv {
  const parsed = ServerEnvSchema.parse({
    CLIPOPO_SERVER_PORT: emptyToUndefined(rawEnv['CLIPOPO_SERVER_PORT']),
    NODE_ENV: emptyToUndefined(rawEnv['NODE_ENV']),
  });

  return {
    port: parsed.CLIPOPO_SERVER_PORT,
    nodeEnv: parsed.NODE_ENV,
  };
}
