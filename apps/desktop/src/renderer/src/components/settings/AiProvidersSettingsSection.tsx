import { useCallback, useMemo, useState, type JSX, type RefObject } from 'react';
import type { AsrProtocol } from '../../../../shared/ipc.js';
import { useRegisterSettingsGuard } from '../../hooks/useRegisterSettingsGuard.js';
import type { VideoSettingsState } from '../../hooks/useVideoSettings.js';
import { Button, Switch } from '../ui/index.js';
import { ApiKeyField, ConnectionTestNotice } from './ApiKeyField.js';
import type { SettingsDirtyGuard } from './settings-draft.js';
import styles from './SettingsShared.module.css';

export function AiProvidersSettingsSection(props: {
  readonly state: VideoSettingsState;
  readonly dirtyGuardRef?: RefObject<SettingsDirtyGuard | null>;
}): JSX.Element {
  const { state, dirtyGuardRef } = props;
  const llmPub = state.aiProviders?.llm;
  const asrPub = state.aiProviders?.asr;

  const [llmEnabled, setLlmEnabled] = useState<boolean | null>(null);
  const [llmBaseUrl, setLlmBaseUrl] = useState<string | null>(null);
  const [llmModel, setLlmModel] = useState<string | null>(null);
  const [llmApiKey, setLlmApiKey] = useState('');
  const [clearLlmKey, setClearLlmKey] = useState(false);

  const [asrEnabled, setAsrEnabled] = useState<boolean | null>(null);
  const [asrProtocol, setAsrProtocol] = useState<AsrProtocol | null>(null);
  const [asrBaseUrl, setAsrBaseUrl] = useState<string | null>(null);
  const [asrModel, setAsrModel] = useState<string | null>(null);
  const [asrLanguage, setAsrLanguage] = useState<string | null>(null);
  const [asrApiKey, setAsrApiKey] = useState('');
  const [clearAsrKey, setClearAsrKey] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const effLlmEnabled = llmEnabled ?? llmPub?.enabled ?? false;
  const effLlmBaseUrl = llmBaseUrl ?? llmPub?.baseUrl ?? '';
  const effLlmModel = llmModel ?? llmPub?.model ?? '';
  const effAsrEnabled = asrEnabled ?? asrPub?.enabled ?? false;
  const effAsrProtocol = asrProtocol ?? asrPub?.protocol ?? 'openai_compatible';
  const effAsrBaseUrl = asrBaseUrl ?? asrPub?.baseUrl ?? '';
  const effAsrModel = asrModel ?? asrPub?.model ?? '';
  const effAsrLang = asrLanguage ?? asrPub?.language ?? '';

  const isDirty =
    llmEnabled !== null ||
    llmBaseUrl !== null ||
    llmModel !== null ||
    llmApiKey.length > 0 ||
    clearLlmKey ||
    asrEnabled !== null ||
    asrProtocol !== null ||
    asrBaseUrl !== null ||
    asrModel !== null ||
    asrLanguage !== null ||
    asrApiKey.length > 0 ||
    clearAsrKey;

  const resetDrafts = useCallback(() => {
    setLlmApiKey('');
    setAsrApiKey('');
    setClearLlmKey(false);
    setClearAsrKey(false);
    setLlmEnabled(null);
    setLlmBaseUrl(null);
    setLlmModel(null);
    setAsrEnabled(null);
    setAsrProtocol(null);
    setAsrBaseUrl(null);
    setAsrModel(null);
    setAsrLanguage(null);
  }, []);

  const handleSave = useCallback(async (): Promise<boolean> => {
    setSavedNotice(false);
    const ok = await state.saveAllSettings({
      aiProviders: {
        llm: {
          enabled: effLlmEnabled,
          baseUrl: effLlmBaseUrl,
          model: effLlmModel,
          ...(llmApiKey.trim() ? { apiKey: llmApiKey.trim() } : {}),
          ...(clearLlmKey ? { clearApiKey: true } : {}),
        },
        asr: {
          enabled: effAsrEnabled,
          protocol: effAsrProtocol,
          baseUrl: effAsrBaseUrl,
          model: effAsrModel,
          language: effAsrLang,
          ...(asrApiKey.trim() ? { apiKey: asrApiKey.trim() } : {}),
          ...(clearAsrKey ? { clearApiKey: true } : {}),
        },
      },
    });
    if (ok) {
      resetDrafts();
      setSavedNotice(true);
    }
    return ok;
  }, [
    asrApiKey,
    clearAsrKey,
    clearLlmKey,
    effAsrBaseUrl,
    effAsrEnabled,
    effAsrLang,
    effAsrModel,
    effAsrProtocol,
    effLlmBaseUrl,
    effLlmEnabled,
    effLlmModel,
    llmApiKey,
    resetDrafts,
    state,
  ]);

  const guard = useMemo<SettingsDirtyGuard>(
    () => ({ isDirty: () => isDirty, save: handleSave, discard: resetDrafts }),
    [handleSave, isDirty, resetDrafts],
  );
  useRegisterSettingsGuard(dirtyGuardRef, !llmPub || !asrPub ? null : guard);

  if (state.loading) return <div className={styles.loading}>正在加载 AI 与转写配置...</div>;
  if (!llmPub || !asrPub) {
    return (
      <div className={styles.notice} data-tone="danger" role="alert">
        {state.error ?? '无法读取 AI 与转写配置'}
      </div>
    );
  }

  const llmTest = state.testResults.llm;
  const asrTest = state.testResults.asr;

  return (
    <div className={styles.stack}>
      <section className={styles.groupSection}>
        <h3 className={styles.groupTitle}>LLM 摘要（OpenAI 兼容接口）</h3>
        <div className={styles.card}>
          <div className={styles.row}>
            <div className={styles.rowText}>
              <div className={styles.rowTitle}>启用 BYOK LLM 摘要</div>
              <div className={styles.rowHint}>密钥经系统钥匙串加密存储在本地。</div>
            </div>
            <div className={styles.inlineRow}>
              <Button
                busy={state.testingKind === 'llm'}
                disabled={state.testingKind !== null}
                onClick={() =>
                  void state.testAiConnection({
                    kind: 'llm',
                    baseUrl: effLlmBaseUrl,
                    model: effLlmModel,
                    ...(clearLlmKey
                      ? { apiKey: '' }
                      : llmApiKey.trim()
                        ? { apiKey: llmApiKey.trim() }
                        : {}),
                  })
                }
              >
                测试连接
              </Button>
              <Switch
                label="启用 LLM 摘要"
                checked={effLlmEnabled}
                onChange={(checked) => {
                  setLlmEnabled(checked);
                  setSavedNotice(false);
                }}
              />
            </div>
          </div>

          <div className={styles.rowBlock}>
            <div className={styles.fieldGrid}>
              <label className={styles.field}>
                <span>Base URL</span>
                <input
                  className={styles.input}
                  type="text"
                  value={effLlmBaseUrl}
                  onChange={(e) => setLlmBaseUrl(e.target.value)}
                  placeholder="OpenAI 兼容接口地址"
                />
              </label>
              <label className={styles.field}>
                <span>模型名称</span>
                <input
                  className={styles.input}
                  type="text"
                  value={effLlmModel}
                  onChange={(e) => setLlmModel(e.target.value)}
                  placeholder="kimi-k3.1-pro / gpt-4o-mini"
                />
              </label>
            </div>
            <ApiKeyField
              value={llmApiKey}
              hasSavedKey={llmPub.hasApiKey}
              clearFlag={clearLlmKey}
              placeholder="输入 sk-... 或兼容服务 API Key"
              onChange={(next) => {
                setLlmApiKey(next);
                if (next) setClearLlmKey(false);
              }}
              onToggleClear={() => {
                setClearLlmKey((prev) => !prev);
                setLlmApiKey('');
              }}
            />
            <ConnectionTestNotice result={llmTest} />
          </div>
        </div>
      </section>

      <section className={styles.groupSection}>
        <h3 className={styles.groupTitle}>语音转写（ASR）</h3>
        <div className={styles.card}>
          <div className={styles.row}>
            <div className={styles.rowText}>
              <div className={styles.rowTitle}>启用 BYOK 语音转写</div>
              <div className={styles.rowHint}>
                支持阿里云百炼 DashScope 与 OpenAI Whisper 兼容接口。
              </div>
            </div>
            <div className={styles.inlineRow}>
              <Button
                busy={state.testingKind === 'asr'}
                disabled={state.testingKind !== null}
                onClick={() =>
                  void state.testAiConnection({
                    kind: 'asr',
                    protocol: effAsrProtocol,
                    baseUrl: effAsrBaseUrl,
                    model: effAsrModel,
                    ...(clearAsrKey
                      ? { apiKey: '' }
                      : asrApiKey.trim()
                        ? { apiKey: asrApiKey.trim() }
                        : {}),
                  })
                }
              >
                测试连接
              </Button>
              <Switch
                label="启用语音转写"
                checked={effAsrEnabled}
                onChange={(checked) => {
                  setAsrEnabled(checked);
                  setSavedNotice(false);
                }}
              />
            </div>
          </div>

          <div className={styles.rowBlock}>
            <label className={styles.field}>
              <span>接口协议</span>
              <select
                className={styles.select}
                value={effAsrProtocol}
                onChange={(e) => setAsrProtocol(e.target.value as AsrProtocol)}
              >
                <option value="openai_compatible">
                  OpenAI Whisper 兼容（硅基流动 / Groq / OpenAI）
                </option>
                <option value="dashscope">
                  阿里云百炼 DashScope（paraformer-v2 / sensevoice-v1）
                </option>
              </select>
            </label>
            <div className={styles.fieldGrid}>
              <label className={styles.field}>
                <span>Base URL</span>
                <input
                  className={styles.input}
                  type="text"
                  value={effAsrBaseUrl}
                  onChange={(e) => setAsrBaseUrl(e.target.value)}
                  placeholder={
                    effAsrProtocol === 'dashscope'
                      ? 'https://dashscope.aliyuncs.com/api/v1'
                      : 'https://api.siliconflow.cn/v1'
                  }
                />
              </label>
              <label className={styles.field}>
                <span>模型名称</span>
                <input
                  className={styles.input}
                  type="text"
                  value={effAsrModel}
                  onChange={(e) => setAsrModel(e.target.value)}
                  placeholder={
                    effAsrProtocol === 'dashscope'
                      ? 'paraformer-v2 / sensevoice-v1'
                      : 'whisper-1 / FunAudioLLM/SenseVoiceSmall'
                  }
                />
              </label>
              <label className={styles.field}>
                <span>默认语言（可选）</span>
                <input
                  className={styles.input}
                  type="text"
                  value={effAsrLang}
                  onChange={(e) => setAsrLanguage(e.target.value)}
                  placeholder="zh / en（留空自动检测）"
                />
              </label>
            </div>
            <ApiKeyField
              value={asrApiKey}
              hasSavedKey={asrPub.hasApiKey}
              clearFlag={clearAsrKey}
              placeholder="输入转写服务 API Key"
              onChange={(next) => {
                setAsrApiKey(next);
                if (next) setClearAsrKey(false);
              }}
              onToggleClear={() => {
                setClearAsrKey((prev) => !prev);
                setAsrApiKey('');
              }}
            />
            <ConnectionTestNotice result={asrTest} />
          </div>
        </div>
      </section>

      <div className={styles.mutedText}>
        启用后，音频或字幕会发送至对应服务，调用可能产生费用。未启用时仍可采集、播放并查看已有字幕。
      </div>

      {state.error && (
        <div className={styles.notice} data-tone="danger" role="alert">
          {state.error}
        </div>
      )}
      {savedNotice && (
        <div className={styles.notice} data-tone="success" role="status">
          已保存 AI 与转写设置
        </div>
      )}

      <div className={styles.actions}>
        <Button variant="primary" busy={state.saving} onClick={() => void handleSave()}>
          保存 AI 设置
        </Button>
      </div>
    </div>
  );
}
