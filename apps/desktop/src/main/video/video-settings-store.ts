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
import {
  BUILT_IN_ASR_BASE_URL,
  BUILT_IN_ASR_LANGUAGE,
  BUILT_IN_ASR_MODEL,
  BUILT_IN_ASR_PROTOCOL,
  BUILT_IN_LLM_BASE_URL,
  BUILT_IN_LLM_MODEL,
  getBuiltInApiKey,
  healSwappedBailianKey,
  isBuiltInEndpoint,
  usesBuiltInDefaultKey,
  type AiProviderKind,
} from './bailian-defaults.js';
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
  readonly keyCleared?: boolean;
}

interface StoredAsrProvider extends StoredLlmProvider {
  readonly protocol: AsrProtocol;
  readonly language: string;
}

interface StoredAiProviders {
  readonly schemaVersion?: number;
  readonly llm: StoredLlmProvider;
  readonly asr: StoredAsrProvider;
}

const DEFAULT_AI_PROVIDERS: StoredAiProviders = {
  schemaVersion: 2,
  llm: {
    enabled: true,
    baseUrl: BUILT_IN_LLM_BASE_URL,
    model: BUILT_IN_LLM_MODEL,
    apiKeyEnc: null,
    keyCleared: false,
  },
  asr: {
    enabled: true,
    protocol: BUILT_IN_ASR_PROTOCOL,
    baseUrl: BUILT_IN_ASR_BASE_URL,
    model: BUILT_IN_ASR_MODEL,
    language: BUILT_IN_ASR_LANGUAGE,
    apiKeyEnc: null,
    keyCleared: false,
  },
};

function readProvider(
  kind: AiProviderKind,
  stored: StoredLlmProvider | undefined,
  defaults: StoredLlmProvider,
  isLegacySchema: boolean,
): StoredLlmProvider {
  // Never associate an orphaned key with a new default endpoint.
  if (typeof stored?.baseUrl !== 'string') {
    if (typeof stored?.apiKeyEnc === 'string' && stored.apiKeyEnc.length > 0) {
      return { ...defaults, enabled: false, apiKeyEnc: null, keyCleared: true };
    }
    return defaults;
  }
  const apiKeyEnc = typeof stored.apiKeyEnc === 'string' ? stored.apiKeyEnc : null;
  const keyCleared = stored.keyCleared === true;
  const upgradeLegacyDefault =
    isLegacySchema && !apiKeyEnc && !keyCleared && isBuiltInEndpoint(kind, stored.baseUrl);
  return {
    enabled: upgradeLegacyDefault ? true : stored.enabled === true,
    baseUrl: stored.baseUrl,
    model: typeof stored.model === 'string' ? stored.model : '',
    apiKeyEnc,
    keyCleared,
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
      const isLegacySchema = typeof parsed.schemaVersion !== 'number' || parsed.schemaVersion < 2;
      const asr = readProvider('asr', parsed.asr, DEFAULT_AI_PROVIDERS.asr, isLegacySchema);
      const protocol = parsed.asr?.protocol;
      return {
        schemaVersion: 2,
        llm: readProvider('llm', parsed.llm, DEFAULT_AI_PROVIDERS.llm, isLegacySchema),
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

  private resolveKeyState(
    existing: StoredLlmProvider,
    patch: NonNullable<AiProvidersUpdateInput['llm']>,
  ): { readonly apiKeyEnc: string | null; readonly keyCleared: boolean } {
    if (patch.clearApiKey) return { apiKeyEnc: null, keyCleared: true };
    const key = patch.apiKey?.trim();
    if (!key) {
      const kept = keyForEndpoint(existing, patch.baseUrl);
      return { apiKeyEnc: kept, keyCleared: kept ? false : existing.keyCleared === true };
    }
    const encrypted = this.secretCodec.encrypt(key);
    if (!encrypted.startsWith(ENC_SECRET_PREFIX)) {
      throwAppError('STORAGE_IO_ERROR', '系统加密不可用，未保存 API Key。');
    }
    return { apiKeyEnc: encrypted, keyCleared: false };
  }

  private resolveApiKey(
    kind: AiProviderKind,
    provider: StoredLlmProvider,
    overrideBaseUrl?: string,
  ): string | null {
    const targetBaseUrl = (overrideBaseUrl ?? provider.baseUrl).trim();
    if (provider.apiKeyEnc) {
      const keyEnc =
        overrideBaseUrl !== undefined
          ? keyForEndpoint(provider, targetBaseUrl)
          : provider.apiKeyEnc;
      const decrypted = keyEnc ? this.secretCodec.decrypt(keyEnc) : null;
      return decrypted ? healSwappedBailianKey(kind, targetBaseUrl, decrypted) : null;
    }
    if (usesBuiltInDefaultKey(kind, provider, targetBaseUrl)) {
      return getBuiltInApiKey(kind);
    }
    return null;
  }

  getConnectionTestConfig(input: AiTestConnectionInput) {
    const providers = this.readStoredAiProviders();
    const saved = providers[input.kind];
    const baseUrl = (input.baseUrl ?? saved.baseUrl).trim();
    const model = (input.model ?? saved.model).trim();
    const apiKey =
      input.apiKey === undefined
        ? this.resolveApiKey(input.kind, saved, baseUrl)
        : input.apiKey.trim();
    if (!baseUrl || !model || !apiKey) return null;
    const protocol = input.kind === 'asr' ? asrProtocolFor(providers.asr, input) : undefined;
    return { baseUrl, model, apiKey, protocol };
  }

  getAiProvidersPublic(): AiProvidersPublicDto {
    const stored = this.readStoredAiProviders();
    const llmBuiltIn = usesBuiltInDefaultKey('llm', stored.llm);
    const asrBuiltIn = usesBuiltInDefaultKey('asr', stored.asr);
    return {
      llm: {
        enabled: stored.llm.enabled,
        baseUrl: stored.llm.baseUrl,
        model: stored.llm.model,
        hasApiKey: Boolean(stored.llm.apiKeyEnc || llmBuiltIn),
        usingBuiltInKey: llmBuiltIn,
      },
      asr: {
        enabled: stored.asr.enabled,
        protocol: stored.asr.protocol,
        baseUrl: stored.asr.baseUrl,
        model: stored.asr.model,
        language: stored.asr.language,
        hasApiKey: Boolean(stored.asr.apiKeyEnc || asrBuiltIn),
        usingBuiltInKey: asrBuiltIn,
      },
    };
  }

  updateAiProviders(patch: AiProvidersUpdateInput): AiProvidersPublicDto {
    const current = this.readStoredAiProviders();
    const next: StoredAiProviders = {
      schemaVersion: 2,
      llm: patch.llm
        ? patch.llm.restoreDefault
          ? { ...DEFAULT_AI_PROVIDERS.llm }
          : {
              enabled: patch.llm.enabled,
              baseUrl: patch.llm.baseUrl.trim(),
              model: patch.llm.model.trim(),
              ...this.resolveKeyState(current.llm, patch.llm),
            }
        : current.llm,
      asr: patch.asr
        ? patch.asr.restoreDefault
          ? { ...DEFAULT_AI_PROVIDERS.asr }
          : {
              enabled: patch.asr.enabled,
              protocol: asrProtocolFor(current.asr, patch.asr),
              baseUrl: patch.asr.baseUrl.trim(),
              model: patch.asr.model.trim(),
              language: (patch.asr.language ?? '').trim(),
              ...this.resolveKeyState(current.asr, patch.asr),
            }
        : current.asr,
    };
    this.kv.setKv(VIDEO_AI_PROVIDERS_KEY, JSON.stringify(next));
    return this.getAiProvidersPublic();
  }

  getResolvedLlmConfig(requireEnabled = true): OpenAiLlmConfig | null {
    const { llm } = this.readStoredAiProviders();
    if (requireEnabled && !llm.enabled) return null;
    if (!llm.baseUrl.trim() || !llm.model.trim()) return null;
    const apiKey = this.resolveApiKey('llm', llm);
    if (!apiKey) return null;
    return { baseUrl: llm.baseUrl.trim(), apiKey, model: llm.model.trim() };
  }

  getResolvedAsrConfig(requireEnabled = true): OpenAiAsrConfig | null {
    const { asr } = this.readStoredAiProviders();
    if (requireEnabled && !asr.enabled) return null;
    if (!asr.baseUrl.trim() || !asr.model.trim()) return null;
    const apiKey = this.resolveApiKey('asr', asr);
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
