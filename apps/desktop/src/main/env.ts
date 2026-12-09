import { z } from 'zod';

const DesktopEnvSchema = z.object({
  ELECTRON_RENDERER_URL: z.string().min(1).optional(),
  CLIPOPO_SERVER_URL: z.string().min(1).default('http://127.0.0.1:8787'),
  CLIPOPO_DEBUG_INSTANCE: z.string().min(1).optional(),
});

export interface DesktopEnv {
  readonly rendererDevUrl: string | undefined;
  readonly serverUrl: string;
  readonly debugInstance: string | undefined;
}

function emptyToUndefined(value: string | undefined): string | undefined {
  return value === '' ? undefined : value;
}

export function loadDesktopEnv(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): DesktopEnv {
  const parsed = DesktopEnvSchema.parse({
    ELECTRON_RENDERER_URL: emptyToUndefined(rawEnv['ELECTRON_RENDERER_URL']),
    CLIPOPO_SERVER_URL: emptyToUndefined(rawEnv['CLIPOPO_SERVER_URL']),
    CLIPOPO_DEBUG_INSTANCE: emptyToUndefined(rawEnv['CLIPOPO_DEBUG_INSTANCE']),
  });

  return {
    rendererDevUrl: parsed.ELECTRON_RENDERER_URL,
    serverUrl: parsed.CLIPOPO_SERVER_URL,
    debugInstance: parsed.CLIPOPO_DEBUG_INSTANCE,
  };
}
