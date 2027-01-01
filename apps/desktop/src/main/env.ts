import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import type { ExternalToolName } from '@clipopo/shared';
import { z } from 'zod';

const optionalFlag = z
  .string()
  .toLowerCase()
  .pipe(z.enum(['0', '1', 'true', 'false']))
  .optional();

const defaultService = 'https://clipopo.gulpwarm.cn';
const httpsOrigin = z
  .url({ protocol: /^https$/ })
  .refine(
    (url) => new URL(url).origin === url,
    'Use an HTTPS origin without a path, credentials or trailing slash',
  );
const productionUrls = z.object({
  CLIPOPO_SERVER_URL: httpsOrigin,
  CLIPOPO_UPDATE_SERVER_URL: httpsOrigin,
});

// Only these two public values may enter the packaged application.
export function readProductionUrls(root: string) {
  const file = join(root, '.env.prod');
  const config = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
  return productionUrls.parse({
    CLIPOPO_SERVER_URL: config['CLIPOPO_SERVER_URL'] ?? defaultService,
    CLIPOPO_UPDATE_SERVER_URL: config['CLIPOPO_UPDATE_SERVER_URL'] ?? defaultService,
  });
}

const DesktopEnvSchema = z.object({
  ELECTRON_RENDERER_URL: z.string().min(1).optional(),
  CLIPOPO_SERVER_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:8788'),
  CLIPOPO_UPDATE_SERVER_URL: z.string().min(1).default(defaultService),
  CLIPOPO_ENABLE_DEV_UPDATER: optionalFlag,
  CLIPOPO_DEBUG_INSTANCE: z
    .string()
    .regex(/^[\w-]{1,32}$/)
    .optional(),
  CLIPOPO_DEBUG_DUMP_CLIP: optionalFlag,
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

function parseOptionalBool(value: '0' | '1' | 'true' | 'false' | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  return value === '1' || value === 'true';
}

export function resolveDesktopProfile(isPackaged: boolean, debugInstance?: string) {
  const instanceName = isPackaged ? null : (debugInstance ?? 'dev');
  const profile = instanceName ? 'Clipopo Workspace-' + instanceName : 'Clipopo Workspace';
  return { profile, instanceName };
}

export function resolveDebugDumpEnabled(
  envOverride: boolean | undefined,
  isPackaged: boolean,
): boolean {
  return envOverride !== undefined ? envOverride : !isPackaged;
}

export function getChildProcessBaseEnv(): Record<string, string | undefined> {
  const child = { ...process.env };
  delete child['DASHSCOPE_API_KEY'];
  return { ...child, PYTHONUTF8: '1' };
}

export function getSystemPathEnv(): string {
  return process.env['PATH'] ?? process.env['Path'] ?? '';
}

export function getWindowsSystemRoot(): string {
  return process.env['SystemRoot'] || process.env['WINDIR'] || 'C:\\Windows';
}

export function loadDesktopEnv(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
  source?: { devRoot: string } | { packagedRoot: string },
): DesktopEnv {
  const file = source && 'devRoot' in source && join(source.devRoot, '.env');
  const defaults = file && existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
  const settings: Record<string, string | undefined> = {};
  for (const key of Object.keys(DesktopEnvSchema.shape)) {
    // Only the launcher may choose the renderer or the profile.
    const fromLauncher = key === 'ELECTRON_RENDERER_URL' || key === 'CLIPOPO_DEBUG_INSTANCE';
    const value = rawEnv[key] ?? (fromLauncher ? undefined : defaults[key]);
    settings[key] = value?.trim() || undefined;
  }
  if (source && 'packagedRoot' in source) {
    const pkg = readFileSync(join(source.packagedRoot, 'package.json'), 'utf8');
    const { clipopo } = z.object({ clipopo: productionUrls }).parse(JSON.parse(pkg));
    Object.assign(settings, clipopo);
  }
  const parsed = DesktopEnvSchema.parse(settings);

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
