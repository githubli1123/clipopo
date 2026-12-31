import type { ExternalToolName } from '@clipopo/shared';
import { z } from 'zod';

const DesktopEnvSchema = z.object({
  ELECTRON_RENDERER_URL: z.string().min(1).optional(),
  CLIPOPO_SERVER_URL: z.string().min(1).default('http://127.0.0.1:8788'),
  CLIPOPO_UPDATE_SERVER_URL: z.string().min(1).default('https://clipopo.gulpwarm.cn'),
  CLIPOPO_ENABLE_DEV_UPDATER: z.enum(['0', '1', 'true', 'false']).optional(),
  CLIPOPO_DEBUG_INSTANCE: z
    .string()
    .regex(/^[\w-]+$/)
    .optional(),
  CLIPOPO_DEBUG_DUMP_CLIP: z.enum(['0', '1', 'true', 'false']).optional(),
  CLIPOPO_FFMPEG_PATH: z.string().min(1).optional(),
  CLIPOPO_FFPROBE_PATH: z.string().min(1).optional(),
  CLIPOPO_YTDLP_PATH: z.string().min(1).optional(),
  CLIPOPO_JS_RUNTIME_PATH: z.string().min(1).optional(),
});

export interface DesktopEnv {
  readonly rendererDevUrl: string | undefined;
  readonly serverUrl: string;
  readonly updateServerUrl: string;
  readonly enableDevUpdater: boolean;
  readonly debugInstance: string | undefined;
  readonly debugDumpClip: boolean | undefined;
  readonly toolOverrides: Partial<Record<ExternalToolName, string>>;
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

export function getChildProcessBaseEnv(): Record<string, string | undefined> {
  return { ...process.env, PYTHONUTF8: '1' };
}

export function getSystemPathEnv(): string {
  return process.env['PATH'] ?? process.env['Path'] ?? '';
}

export function getWindowsSystemRoot(): string {
  return process.env['SystemRoot'] || process.env['WINDIR'] || 'C:\\Windows';
}

export function loadDesktopEnv(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): DesktopEnv {
  const parsed = DesktopEnvSchema.parse({
    ELECTRON_RENDERER_URL: emptyToUndefined(rawEnv['ELECTRON_RENDERER_URL']),
    CLIPOPO_SERVER_URL: emptyToUndefined(rawEnv['CLIPOPO_SERVER_URL']),
    CLIPOPO_UPDATE_SERVER_URL: emptyToUndefined(rawEnv['CLIPOPO_UPDATE_SERVER_URL']),
    CLIPOPO_ENABLE_DEV_UPDATER: emptyToUndefined(
      rawEnv['CLIPOPO_ENABLE_DEV_UPDATER']?.toLowerCase(),
    ),
    CLIPOPO_DEBUG_INSTANCE: emptyToUndefined(rawEnv['CLIPOPO_DEBUG_INSTANCE']),
    CLIPOPO_DEBUG_DUMP_CLIP: emptyToUndefined(rawEnv['CLIPOPO_DEBUG_DUMP_CLIP']?.toLowerCase()),
    CLIPOPO_FFMPEG_PATH: emptyToUndefined(rawEnv['CLIPOPO_FFMPEG_PATH']),
    CLIPOPO_FFPROBE_PATH: emptyToUndefined(rawEnv['CLIPOPO_FFPROBE_PATH']),
    CLIPOPO_YTDLP_PATH: emptyToUndefined(rawEnv['CLIPOPO_YTDLP_PATH']),
    CLIPOPO_JS_RUNTIME_PATH: emptyToUndefined(rawEnv['CLIPOPO_JS_RUNTIME_PATH']),
  });

  const toolOverrides: Partial<Record<ExternalToolName, string>> = {};
  if (parsed.CLIPOPO_FFMPEG_PATH) toolOverrides.ffmpeg = parsed.CLIPOPO_FFMPEG_PATH;
  if (parsed.CLIPOPO_FFPROBE_PATH) toolOverrides.ffprobe = parsed.CLIPOPO_FFPROBE_PATH;
  if (parsed.CLIPOPO_YTDLP_PATH) toolOverrides['yt-dlp'] = parsed.CLIPOPO_YTDLP_PATH;
  if (parsed.CLIPOPO_JS_RUNTIME_PATH) toolOverrides['js-runtime'] = parsed.CLIPOPO_JS_RUNTIME_PATH;

  return {
    rendererDevUrl: parsed.ELECTRON_RENDERER_URL,
    serverUrl: parsed.CLIPOPO_SERVER_URL,
    updateServerUrl: parsed.CLIPOPO_UPDATE_SERVER_URL,
    enableDevUpdater: parseOptionalBool(parsed.CLIPOPO_ENABLE_DEV_UPDATER) ?? false,
    debugInstance: parsed.CLIPOPO_DEBUG_INSTANCE,
    debugDumpClip: parseOptionalBool(parsed.CLIPOPO_DEBUG_DUMP_CLIP),
    toolOverrides,
  };
}
