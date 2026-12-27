import {
  VideoClipSettingsSchema,
  throwAppError,
  type ExternalToolName,
  type VideoClipSettings,
} from '@clipopo/shared';
import type {
  AiProvidersPublicDto,
  AiProvidersUpdateInput,
  AiTestConnectionInput,
  AsrProtocol,
} from '../../shared/video-ipc-schemas.js';
import { createPlainSecretCodec, ENC_SECRET_PREFIX, type SecretCodec } from '../db/secret-codec.js';
import { resolveAsrProtocol } from './asr-factory.js';
import { normalizeBaseUrl } from './openai-llm.js';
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

const BAILIAN_WORKSPACE = 'https://ws-5h6q9vxg5mxqmset.cn-beijing.maas.aliyuncs.com';

const DEFAULT_AI_PROVIDERS: StoredAiProviders = {
  llm: {
    enabled: false,
    baseUrl: BAILIAN_WORKSPACE + '/compatible-mode/v1',
    model: 'kimi-k3.1-pro',
    apiKeyEnc: null,
  },
  asr: {
    enabled: false,
    protocol: 'dashscope',
    baseUrl: BAILIAN_WORKSPACE + '/api/v1',
    model: 'paraformer-v2',
    language: 'zh',
    apiKeyEnc: null,
  },
};

function readProvider(
  stored: StoredLlmProvider | undefined,
  defaults: StoredLlmProvider,
): StoredLlmProvider {
  // Never associate an orphaned key with a new default endpoint.
  if (typeof stored?.baseUrl !== 'string') return defaults;
  return {
    enabled: stored.enabled === true,
    baseUrl: stored.baseUrl,
    model: typeof stored.model === 'string' ? stored.model : '',
    apiKeyEnc: typeof stored.apiKeyEnc === 'string' ? stored.apiKeyEnc : null,
  };
}

function keyForEndpoint(provider: StoredLlmProvider, baseUrl: string): string | null {
  if (provider.apiKeyEnc && normalizeBaseUrl(baseUrl) !== normalizeBaseUrl(provider.baseUrl)) {
    throwAppError('INVALID_INPUT', '服务地址已更改，请重新输入对应的 API Key 或清除旧密钥。');
  }
  return provider.apiKeyEnc;
}

function asrProtocolFor(
  saved: StoredAsrProvider,
  input: Pick<AiTestConnectionInput, 'baseUrl' | 'model' | 'protocol'>,
): AsrProtocol {
  if (input.protocol) return input.protocol;
  const baseUrl = input.baseUrl ?? saved.baseUrl;
  return normalizeBaseUrl(baseUrl) === normalizeBaseUrl(saved.baseUrl)
    ? saved.protocol
    : resolveAsrProtocol({ baseUrl, model: input.model ?? saved.model });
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
      const asr = readProvider(parsed.asr, DEFAULT_AI_PROVIDERS.asr);
      const protocol = parsed.asr?.protocol;
      return {
        llm: readProvider(parsed.llm, DEFAULT_AI_PROVIDERS.llm),
        asr: {
          ...asr,
          protocol:
            protocol === 'dashscope' || protocol === 'openai_compatible'
              ? protocol
              : resolveAsrProtocol(asr),
          language:
            typeof parsed.asr?.language === 'string'
              ? parsed.asr.language
              : DEFAULT_AI_PROVIDERS.asr.language,
        },
      };
    } catch {
      return DEFAULT_AI_PROVIDERS;
    }
  }

  private resolveKeyEnc(
    existing: StoredLlmProvider,
    patch: NonNullable<AiProvidersUpdateInput['llm']>,
  ): string | null {
    if (patch.clearApiKey) return null;
    const key = patch.apiKey?.trim();
    if (!key) return keyForEndpoint(existing, patch.baseUrl);
    const encrypted = this.secretCodec.encrypt(key);
    if (!encrypted.startsWith(ENC_SECRET_PREFIX)) {
      throwAppError('STORAGE_IO_ERROR', '系统加密不可用，未保存 API Key。');
    }
    return encrypted;
  }

  getConnectionTestConfig(input: AiTestConnectionInput) {
    const providers = this.readStoredAiProviders();
    const saved = providers[input.kind];
    const baseUrl = (input.baseUrl ?? saved.baseUrl).trim();
    const model = (input.model ?? saved.model).trim();
    const storedKey = input.apiKey === undefined ? keyForEndpoint(saved, baseUrl) : null;
    const apiKey = storedKey ? this.secretCodec.decrypt(storedKey) : input.apiKey?.trim();
    if (!baseUrl || !model || !apiKey) return null;
    const protocol = input.kind === 'asr' ? asrProtocolFor(providers.asr, input) : undefined;
    return { baseUrl, model, apiKey, protocol };
  }

  getAiProvidersPublic(): AiProvidersPublicDto {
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

  updateAiProviders(patch: AiProvidersUpdateInput): AiProvidersPublicDto {
    const current = this.readStoredAiProviders();
    const next: StoredAiProviders = {
      llm: patch.llm
        ? {
            enabled: patch.llm.enabled,
            baseUrl: patch.llm.baseUrl.trim(),
            model: patch.llm.model.trim(),
            apiKeyEnc: this.resolveKeyEnc(current.llm, patch.llm),
          }
        : current.llm,
      asr: patch.asr
        ? {
            enabled: patch.asr.enabled,
            protocol: asrProtocolFor(current.asr, patch.asr),
            baseUrl: patch.asr.baseUrl.trim(),
            model: patch.asr.model.trim(),
            language: (patch.asr.language ?? '').trim(),
            apiKeyEnc: this.resolveKeyEnc(current.asr, patch.asr),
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
