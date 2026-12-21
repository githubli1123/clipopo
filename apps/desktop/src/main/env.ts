import { z } from 'zod';

const DesktopEnvSchema = z.object({
  ELECTRON_RENDERER_URL: z.string().min(1).optional(),
  CLIPOPO_SERVER_URL: z.string().min(1).default('http://127.0.0.1:8788'),
  CLIPOPO_DEBUG_INSTANCE: z.string().min(1).optional(),
  CLIPOPO_DEBUG_DUMP_CLIP: z.enum(['0', '1', 'true', 'false']).optional(),
});

export interface DesktopEnv {
  readonly rendererDevUrl: string | undefined;
  readonly serverUrl: string;
  readonly debugInstance: string | undefined;
  readonly debugDumpClip: boolean | undefined;
}

function emptyToUndefined(value: string | undefined): string | undefined {
  return value === '' ? undefined : value;
}

function parseOptionalBool(value: '0' | '1' | 'true' | 'false' | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  return value === '1' || value === 'true';
}

export function resolveDebugDumpEnabled(
  envOverride: boolean | undefined,
  isPackaged: boolean,
): boolean {
  return envOverride !== undefined ? envOverride : !isPackaged;
}

export function loadDesktopEnv(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): DesktopEnv {
  const parsed = DesktopEnvSchema.parse({
    ELECTRON_RENDERER_URL: emptyToUndefined(rawEnv['ELECTRON_RENDERER_URL']),
    CLIPOPO_SERVER_URL: emptyToUndefined(rawEnv['CLIPOPO_SERVER_URL']),
    CLIPOPO_DEBUG_INSTANCE: emptyToUndefined(rawEnv['CLIPOPO_DEBUG_INSTANCE']),
    CLIPOPO_DEBUG_DUMP_CLIP: emptyToUndefined(rawEnv['CLIPOPO_DEBUG_DUMP_CLIP']?.toLowerCase()),
  });

  return {
    rendererDevUrl: parsed.ELECTRON_RENDERER_URL,
    serverUrl: parsed.CLIPOPO_SERVER_URL,
    debugInstance: parsed.CLIPOPO_DEBUG_INSTANCE,
    debugDumpClip: parseOptionalBool(parsed.CLIPOPO_DEBUG_DUMP_CLIP),
  };
}
