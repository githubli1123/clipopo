import {
  VideoClipSettingsSchema,
  type ExternalToolName,
  type VideoClipSettings,
} from '@clipopo/shared';
const VIDEO_SETTINGS_KEY = 'video_clip_settings';
const VIDEO_TOOL_OVERRIDES_KEY = 'video_tool_overrides';
const VIDEO_PROXY_URL_KEY = 'video_proxy_url';
const VALID_TOOLS: readonly ExternalToolName[] = ['ffmpeg', 'ffprobe', 'yt-dlp', 'js-runtime'];

export interface KvStoreLike {
  getKv(key: string): string | null;
  setKv(key: string, value: string): void;
}

function normalizeOverrides(
  raw: Readonly<Record<string, unknown>> | null | undefined,
): Partial<Record<ExternalToolName, string>> {
  const result: Partial<Record<ExternalToolName, string>> = {};
  if (!raw) return result;
  for (const tool of VALID_TOOLS) {
    const val = raw[tool];
    if (typeof val === 'string' && val.trim().length > 0) {
      result[tool] = val.trim();
    }
  }
  return result;
}

export class VideoSettingsStore {
  constructor(private readonly kv: KvStoreLike) {}

  getSettings(): VideoClipSettings {
    const raw = this.kv.getKv(VIDEO_SETTINGS_KEY);
    if (!raw) return VideoClipSettingsSchema.parse({});
    try {
      const parsed = VideoClipSettingsSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : VideoClipSettingsSchema.parse({});
    } catch {
      return VideoClipSettingsSchema.parse({});
    }
  }

  setSettings(next: VideoClipSettings): VideoClipSettings {
    const validated = VideoClipSettingsSchema.parse(next);
    this.kv.setKv(VIDEO_SETTINGS_KEY, JSON.stringify(validated));
    return validated;
  }

  getToolOverrides(): Partial<Record<ExternalToolName, string>> {
    const raw = this.kv.getKv(VIDEO_TOOL_OVERRIDES_KEY);
    if (!raw) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object'
        ? normalizeOverrides(parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }

  setToolOverrides(
    next: Partial<Record<ExternalToolName, string>>,
  ): Partial<Record<ExternalToolName, string>> {
    const normalized = normalizeOverrides(next);
    this.kv.setKv(VIDEO_TOOL_OVERRIDES_KEY, JSON.stringify(normalized));
    return normalized;
  }

  getProxyUrl(): string {
    return (this.kv.getKv(VIDEO_PROXY_URL_KEY) ?? '').trim();
  }

  setProxyUrl(url: string): string {
    const trimmed = url.trim();
    this.kv.setKv(VIDEO_PROXY_URL_KEY, trimmed);
    return trimmed;
  }
}
