import { z } from 'zod';

const DesktopEnvSchema = z.object({
  ELECTRON_RENDERER_URL: z.string().min(1).optional(),
});

export interface DesktopEnv {
  readonly rendererDevUrl: string | undefined;
}

export function loadDesktopEnv(): DesktopEnv {
  const rawUrl = process.env['ELECTRON_RENDERER_URL'];
  const parsed = DesktopEnvSchema.parse({
    ELECTRON_RENDERER_URL: rawUrl === '' ? undefined : rawUrl,
  });

  return {
    rendererDevUrl: parsed.ELECTRON_RENDERER_URL,
  };
}
