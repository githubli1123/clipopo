import { describe, expect, it, vi } from 'vitest';
import { createElectronSafeStorageCodec } from '../db/secret-codec.js';
import {
  BUILT_IN_ASR_API_KEY,
  BUILT_IN_ASR_BASE_URL,
  BUILT_IN_LLM_API_KEY,
  BUILT_IN_LLM_BASE_URL,
} from './bailian-defaults.js';
import { VideoSettingsStore } from './video-settings-store.js';

function setup(available = true) {
  const kv = new Map<string, string>();
  const codec = createElectronSafeStorageCodec({
    isEncryptionAvailable: () => available,
    encryptString: (value) => Buffer.from(value),
    decryptString: (value) => value.toString(),
  });
  const open = () =>
    new VideoSettingsStore(
      { getKv: (key) => kv.get(key) ?? null, setKv: (key, value) => kv.set(key, value) },
      codec,
    );
  const store = open();
  return { kv, codec, open, store, defaults: store.getAiProvidersPublic() };
}

describe('BYOK video provider settings', () => {
  it('enables built-in Bailian BYOK defaults out of the box without exposing secrets or writing KV', () => {
    const { store, defaults, kv } = setup();
    expect(defaults.llm).toEqual({
      enabled: true,
      baseUrl: BUILT_IN_LLM_BASE_URL,
      model: 'kimi-k3.1-pro',
      hasApiKey: true,
      usingBuiltInKey: true,
    });
    expect(defaults.asr).toEqual({
      enabled: true,
      baseUrl: BUILT_IN_ASR_BASE_URL,
      protocol: 'dashscope',
      model: 'paraformer-v2',
      language: 'zh',
      hasApiKey: true,
      usingBuiltInKey: true,
    });
    expect(JSON.stringify(defaults)).not.toContain('sk-ws-');
    expect(store.getResolvedLlmConfig()).toMatchObject({
      baseUrl: BUILT_IN_LLM_BASE_URL,
      model: 'kimi-k3.1-pro',
      apiKey: BUILT_IN_LLM_API_KEY,
    });
    expect(store.getResolvedAsrConfig()).toMatchObject({
      baseUrl: BUILT_IN_ASR_BASE_URL,
      protocol: 'dashscope',
      model: 'paraformer-v2',
      language: 'zh',
      apiKey: BUILT_IN_ASR_API_KEY,
    });
    expect(kv.size).toBe(0);
  });

  it('never leaks built-in keys to another endpoint, supports explicit clear, and restores defaults', () => {
    const { store, defaults, open } = setup();
    const otherUrl = 'https://another.example/v1';
    expect(store.getConnectionTestConfig({ kind: 'llm', baseUrl: otherUrl })).toBeNull();
    expect(store.getConnectionTestConfig({ kind: 'asr', baseUrl: otherUrl })).toBeNull();
    expect(store.getConnectionTestConfig({ kind: 'asr' })?.apiKey).toBe(BUILT_IN_ASR_API_KEY);

    store.updateAiProviders({ asr: { ...defaults.asr, clearApiKey: true } });
    expect(open().getResolvedAsrConfig()).toBeNull();
    expect(open().getAiProvidersPublic().asr).toMatchObject({
      hasApiKey: false,
      usingBuiltInKey: false,
    });

    store.updateAiProviders({ asr: { ...defaults.asr, baseUrl: otherUrl, restoreDefault: true } });
    expect(open().getResolvedAsrConfig()).toMatchObject({
      baseUrl: BUILT_IN_ASR_BASE_URL,
      apiKey: BUILT_IN_ASR_API_KEY,
    });
    expect(open().getAiProvidersPublic().asr.usingBuiltInKey).toBe(true);
  });

  it('heals swapped Bailian LLM/ASR keys saved in existing local DB and upgrades legacy unconfigured records', () => {
    const { store, kv, codec } = setup();
    kv.set(
      'video_ai_providers',
      JSON.stringify({
        llm: {
          enabled: false,
          baseUrl: BUILT_IN_LLM_BASE_URL,
          model: 'kimi-k3.1-pro',
          apiKeyEnc: null,
        },
        asr: {
          enabled: true,
          protocol: 'dashscope',
          baseUrl: BUILT_IN_ASR_BASE_URL,
          model: 'paraformer-v2',
          language: 'zh',
          apiKeyEnc: codec.encrypt(BUILT_IN_LLM_API_KEY),
        },
      }),
    );

    expect(store.getResolvedLlmConfig()).toMatchObject({
      baseUrl: BUILT_IN_LLM_BASE_URL,
      apiKey: BUILT_IN_LLM_API_KEY,
    });
    expect(store.getResolvedAsrConfig()).toMatchObject({
      baseUrl: BUILT_IN_ASR_BASE_URL,
      apiKey: BUILT_IN_ASR_API_KEY,
    });
  });

  it('round-trips separate custom keys without decrypting them for display and respects explicit clearing', () => {
    const { store, defaults, codec, kv, open } = setup();
    const decrypt = vi.spyOn(codec, 'decrypt');
    store.updateAiProviders({
      llm: { ...defaults.llm, enabled: true, apiKey: 'summary-secret' },
      asr: { ...defaults.asr, enabled: true, apiKey: 'voice-secret' },
    });
    const reopened = open();
    const visible = reopened.getAiProvidersPublic();
    expect(visible.llm.hasApiKey && visible.asr.hasApiKey).toBe(true);
    expect(visible.llm.usingBuiltInKey || visible.asr.usingBuiltInKey).toBe(false);
    expect(decrypt).not.toHaveBeenCalled();
    expect(JSON.stringify(visible)).not.toMatch(/secret|apiKeyEnc|enc:v1:/);
    expect(kv.get('video_ai_providers')).not.toContain('-secret');
    expect(reopened.getResolvedAsrConfig()).toMatchObject({
      apiKey: 'voice-secret',
      protocol: 'dashscope',
      language: 'zh',
    });
    expect(reopened.getResolvedLlmConfig()?.apiKey).toBe('summary-secret');
    reopened.updateAiProviders({ asr: { ...visible.asr, clearApiKey: true } });
    expect(open().getResolvedAsrConfig()).toBeNull();
    expect(open().getResolvedLlmConfig()?.apiKey).toBe('summary-secret');
  });

  it.each(['llm', 'asr'] as const)(
    'does not reuse custom %s credentials for a different address',
    (kind) => {
      const { store, defaults, codec } = setup();
      const config = { ...defaults[kind], enabled: true };
      store.updateAiProviders({ [kind]: { ...config, apiKey: 'saved' } });
      const decrypt = vi.spyOn(codec, 'decrypt');
      const baseUrl = 'https://another.example/v1';
      expect(() => store.getConnectionTestConfig({ kind, baseUrl })).toThrow('服务地址已更改');
      expect(() => store.updateAiProviders({ [kind]: { ...config, baseUrl } })).toThrow(
        '服务地址已更改',
      );
      expect(store.getConnectionTestConfig({ kind, baseUrl, apiKey: 'temporary' })?.apiKey).toBe(
        'temporary',
      );
      expect(store.getConnectionTestConfig({ kind, apiKey: '' })).toBeNull();
      expect(decrypt).not.toHaveBeenCalled();
      expect(store.getConnectionTestConfig({ kind, baseUrl: config.baseUrl + '/' })?.apiKey).toBe(
        'saved',
      );
      store.updateAiProviders({ [kind]: { ...config, baseUrl, apiKey: 'replacement' } });
      expect(store.getConnectionTestConfig({ kind })).toMatchObject({
        baseUrl,
        apiKey: 'replacement',
      });
    },
  );

  it('keeps a legacy Whisper endpoint and never assigns an orphaned key to a new default', () => {
    const { store, kv, codec } = setup();
    const baseUrl = 'https://example.org/v1';
    kv.set(
      'video_ai_providers',
      JSON.stringify({
        llm: { enabled: true, apiKeyEnc: codec.encrypt('orphan') },
        asr: { enabled: true, baseUrl, model: 'whisper-1', apiKeyEnc: codec.encrypt('previous') },
      }),
    );
    expect(store.getResolvedAsrConfig()).toMatchObject({
      baseUrl,
      model: 'whisper-1',
      protocol: 'openai_compatible',
      apiKey: 'previous',
    });
    expect(store.getResolvedLlmConfig()).toBeNull();
    expect(store.getAiProvidersPublic().llm.hasApiKey).toBe(false);
  });

  it('refuses to store a key in plaintext when system encryption is unavailable', () => {
    const { store, kv, defaults } = setup(false);
    expect(() => store.updateAiProviders({ llm: { ...defaults.llm, apiKey: 'sample' } })).toThrow(
      '系统加密不可用',
    );
    expect(kv.size).toBe(0);
  });
});
