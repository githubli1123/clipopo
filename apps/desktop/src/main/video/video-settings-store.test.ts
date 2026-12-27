import { describe, expect, it, vi } from 'vitest';
import { createElectronSafeStorageCodec } from '../db/secret-codec.js';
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
  it('prefills the two Bailian endpoints without distributing credentials or enabling requests', () => {
    const { store, defaults, kv } = setup();
    const workspace = 'https://ws-5h6q9vxg5mxqmset.cn-beijing.maas.aliyuncs.com';
    expect(defaults.llm).toEqual({
      enabled: false,
      baseUrl: workspace + '/compatible-mode/v1',
      model: 'kimi-k3.1-pro',
      hasApiKey: false,
    });
    expect(defaults.asr).toEqual({
      enabled: false,
      baseUrl: workspace + '/api/v1',
      protocol: 'dashscope',
      model: 'paraformer-v2',
      language: 'zh',
      hasApiKey: false,
    });
    expect(store.getResolvedLlmConfig()).toBeNull();
    expect(store.getResolvedAsrConfig()).toBeNull();
    expect(kv.size).toBe(0);
  });

  it('round-trips separate keys without decrypting them for display and respects explicit clearing', () => {
    const { store, defaults, codec, kv, open } = setup();
    const decrypt = vi.spyOn(codec, 'decrypt');
    store.updateAiProviders({
      llm: { ...defaults.llm, enabled: true, apiKey: 'summary-secret' },
      asr: { ...defaults.asr, enabled: true, apiKey: 'voice-secret' },
    });
    const reopened = open();
    const visible = reopened.getAiProvidersPublic();
    expect(visible.llm.hasApiKey && visible.asr.hasApiKey).toBe(true);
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
    'does not reuse %s credentials for a different address',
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
