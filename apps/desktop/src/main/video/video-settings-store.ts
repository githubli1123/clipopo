import {
  VideoClipSettingsSchema,
  type ExternalToolName,
  type VideoClipSettings,
} from '@clipopo/shared';
import type { AsrProtocol } from '../../shared/video-ipc-schemas.js';
import { createPlainSecretCodec, type SecretCodec } from '../db/secret-codec.js';
import { resolveAsrProtocol } from './asr-factory.js';
import type { OpenAiAsrConfig, OpenAiLlmConfig } from './openai-providers.js';

const VIDEO_SETTINGS_KEY = 'video_clip_settings';
const VIDEO_TOOL_OVERRIDES_KEY = 'video_tool_overrides';
const VIDEO_PROXY_URL_KEY = 'video_proxy_url';
const VIDEO_AI_PROVIDERS_KEY = 'video_ai_providers';
const VALID_TOOLS: readonly ExternalToolName[] = ['ffmpeg', 'ffprobe', 'yt-dlp', 'js-runtime'];

export interface KvStoreLike {
  getKv(key: string): string | null;
  setKv(key: string, value: string): void;
}

interface StoredLlmProvider {
  readonly enabled: boolean;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKeyEnc: string | null;
}

interface StoredAsrProvider extends StoredLlmProvider {
  readonly protocol: AsrProtocol;
  readonly language: string;
}

interface StoredAiProviders {
  readonly llm: StoredLlmProvider;
  readonly asr: StoredAsrProvider;
}

export interface AiProvidersPublicState {
  readonly llm: {
    readonly enabled: boolean;
    readonly baseUrl: string;
    readonly model: string;
    readonly hasApiKey: boolean;
  };
  readonly asr: {
    readonly enabled: boolean;
    readonly protocol: AsrProtocol;
    readonly baseUrl: string;
    readonly model: string;
    readonly language: string;
    readonly hasApiKey: boolean;
  };
}

export interface AiProvidersUpdatePatch {
  readonly llm?: {
    readonly enabled: boolean;
    readonly baseUrl: string;
    readonly model: string;
    readonly apiKey?: string;
    readonly clearApiKey?: boolean;
  };
  readonly asr?: {
    readonly enabled: boolean;
    readonly protocol?: AsrProtocol;
    readonly baseUrl: string;
    readonly model: string;
    readonly language?: string;
    readonly apiKey?: string;
    readonly clearApiKey?: boolean;
  };
}

const DEFAULT_AI_PROVIDERS: StoredAiProviders = {
  llm: {
    enabled: false,
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKeyEnc: null,
  },
  asr: {
    enabled: false,
    protocol: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: 'whisper-1',
    language: 'zh',
    apiKeyEnc: null,
  },
};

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
  constructor(
    private readonly kv: KvStoreLike,
    private readonly secretCodec: SecretCodec = createPlainSecretCodec(),
  ) {}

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

  private readStoredAiProviders(): StoredAiProviders {
    const raw = this.kv.getKv(VIDEO_AI_PROVIDERS_KEY);
    if (!raw) return DEFAULT_AI_PROVIDERS;
    try {
      const parsed = JSON.parse(raw) as Partial<StoredAiProviders>;
      return {
        llm: {
          enabled: Boolean(parsed.llm?.enabled),
          baseUrl:
            typeof parsed.llm?.baseUrl === 'string'
              ? parsed.llm.baseUrl
              : DEFAULT_AI_PROVIDERS.llm.baseUrl,
          model:
            typeof parsed.llm?.model === 'string'
              ? parsed.llm.model
              : DEFAULT_AI_PROVIDERS.llm.model,
          apiKeyEnc: typeof parsed.llm?.apiKeyEnc === 'string' ? parsed.llm.apiKeyEnc : null,
        },
        asr: (() => {
          const baseUrl =
            typeof parsed.asr?.baseUrl === 'string'
              ? parsed.asr.baseUrl
              : DEFAULT_AI_PROVIDERS.asr.baseUrl;
          const model =
            typeof parsed.asr?.model === 'string'
              ? parsed.asr.model
              : DEFAULT_AI_PROVIDERS.asr.model;
          const rawProtocol = parsed.asr?.protocol;
          const protocol: AsrProtocol =
            rawProtocol === 'dashscope' || rawProtocol === 'openai_compatible'
              ? rawProtocol
              : resolveAsrProtocol({ baseUrl, model });
          return {
            enabled: Boolean(parsed.asr?.enabled),
            protocol,
            baseUrl,
            model,
            language:
              typeof parsed.asr?.language === 'string'
                ? parsed.asr.language
                : DEFAULT_AI_PROVIDERS.asr.language,
            apiKeyEnc: typeof parsed.asr?.apiKeyEnc === 'string' ? parsed.asr.apiKeyEnc : null,
          };
        })(),
      };
    } catch {
      return DEFAULT_AI_PROVIDERS;
    }
  }

  private resolveKeyEnc(
    existing: string | null,
    incomingKey?: string,
    clearApiKey?: boolean,
  ): string | null {
    if (clearApiKey) return null;
    if (incomingKey !== undefined && incomingKey.trim().length > 0) {
      return this.secretCodec.encrypt(incomingKey.trim());
    }
    return existing;
  }

  getAiProvidersPublic(): AiProvidersPublicState {
    const stored = this.readStoredAiProviders();
    return {
      llm: {
        enabled: stored.llm.enabled,
        baseUrl: stored.llm.baseUrl,
        model: stored.llm.model,
        hasApiKey: Boolean(stored.llm.apiKeyEnc),
      },
      asr: {
        enabled: stored.asr.enabled,
        protocol: stored.asr.protocol,
        baseUrl: stored.asr.baseUrl,
        model: stored.asr.model,
        language: stored.asr.language,
        hasApiKey: Boolean(stored.asr.apiKeyEnc),
      },
    };
  }

  updateAiProviders(patch: AiProvidersUpdatePatch): AiProvidersPublicState {
    const current = this.readStoredAiProviders();
    const next: StoredAiProviders = {
      llm: patch.llm
        ? {
            enabled: patch.llm.enabled,
            baseUrl: patch.llm.baseUrl.trim(),
            model: patch.llm.model.trim(),
            apiKeyEnc: this.resolveKeyEnc(
              current.llm.apiKeyEnc,
              patch.llm.apiKey,
              patch.llm.clearApiKey,
            ),
          }
        : current.llm,
      asr: patch.asr
        ? {
            enabled: patch.asr.enabled,
            protocol: patch.asr.protocol ?? current.asr.protocol,
            baseUrl: patch.asr.baseUrl.trim(),
            model: patch.asr.model.trim(),
            language: (patch.asr.language ?? '').trim(),
            apiKeyEnc: this.resolveKeyEnc(
              current.asr.apiKeyEnc,
              patch.asr.apiKey,
              patch.asr.clearApiKey,
            ),
          }
        : current.asr,
    };
    this.kv.setKv(VIDEO_AI_PROVIDERS_KEY, JSON.stringify(next));
    return this.getAiProvidersPublic();
  }

  getResolvedLlmConfig(requireEnabled = true): OpenAiLlmConfig | null {
    const { llm } = this.readStoredAiProviders();
    if (requireEnabled && !llm.enabled) return null;
    if (!llm.apiKeyEnc || !llm.baseUrl.trim() || !llm.model.trim()) return null;
    const apiKey = this.secretCodec.decrypt(llm.apiKeyEnc);
    if (!apiKey) return null;
    return { baseUrl: llm.baseUrl.trim(), apiKey, model: llm.model.trim() };
  }

  getResolvedAsrConfig(requireEnabled = true): OpenAiAsrConfig | null {
    const { asr } = this.readStoredAiProviders();
    if (requireEnabled && !asr.enabled) return null;
    if (!asr.apiKeyEnc || !asr.baseUrl.trim() || !asr.model.trim()) return null;
    const apiKey = this.secretCodec.decrypt(asr.apiKeyEnc);
    if (!apiKey) return null;
    return {
      protocol: asr.protocol,
      baseUrl: asr.baseUrl.trim(),
      apiKey,
      model: asr.model.trim(),
      ...(asr.language.trim() ? { language: asr.language.trim() } : {}),
    };
  }
}
