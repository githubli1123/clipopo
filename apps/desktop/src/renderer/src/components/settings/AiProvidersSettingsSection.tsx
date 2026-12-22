import { useState, type JSX } from 'react';
import type { AsrProtocol } from '../../../../shared/ipc.js';
import type { VideoSettingsState } from '../../hooks/useVideoSettings.js';

export function AiProvidersSettingsSection(props: {
  readonly state: VideoSettingsState;
}): JSX.Element {
  const { state } = props;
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

  if (state.loading) {
    return <div style={{ color: 'var(--muted)', fontSize: 13 }}>正在加载 AI 与转写配置...</div>;
  }

  const effLlmEnabled = llmEnabled ?? llmPub?.enabled ?? false;
  const effLlmBaseUrl = llmBaseUrl ?? llmPub?.baseUrl ?? 'https://api.openai.com/v1';
  const effLlmModel = llmModel ?? llmPub?.model ?? 'gpt-4o-mini';

  const effAsrEnabled = asrEnabled ?? asrPub?.enabled ?? false;
  const effAsrProtocol: AsrProtocol = asrProtocol ?? asrPub?.protocol ?? 'openai_compatible';
  const effAsrBaseUrl = asrBaseUrl ?? asrPub?.baseUrl ?? 'https://api.openai.com/v1';
  const effAsrModel = asrModel ?? asrPub?.model ?? 'whisper-1';
  const effAsrLang = asrLanguage ?? asrPub?.language ?? 'zh';

  async function handleSave(): Promise<void> {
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
      setSavedNotice(true);
    }
  }

  const llmTest = state.testResults.llm;
  const asrTest = state.testResults.asr;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="settings-card">
        <div className="settings-card-head">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
            <input
              type="checkbox"
              checked={effLlmEnabled}
              onChange={(e) => {
                setLlmEnabled(e.target.checked);
                setSavedNotice(false);
              }}
            />
            <span>启用 BYOK LLM 摘要（OpenAI 兼容接口）</span>
          </label>
          <button
            type="button"
            className="pill-btn"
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
            {state.testingKind === 'llm' ? '测试中...' : '测试连接'}
          </button>
        </div>

        <div className="settings-field-grid">
          <label className="settings-field">
            <span>Base URL</span>
            <input
              className="settings-input"
              type="text"
              value={effLlmBaseUrl}
              onChange={(e) => setLlmBaseUrl(e.target.value)}
              placeholder="https://api.openai.com/v1"
            />
          </label>
          <label className="settings-field">
            <span>模型名称</span>
            <input
              className="settings-input"
              type="text"
              value={effLlmModel}
              onChange={(e) => setLlmModel(e.target.value)}
              placeholder="gpt-4o-mini / deepseek-chat"
            />
          </label>
        </div>

        <label className="settings-field">
          <span>API Key（本地系统密钥加密存储）</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className="settings-input"
              style={{ flex: 1 }}
              type="password"
              value={llmApiKey}
              onChange={(e) => {
                setLlmApiKey(e.target.value);
                if (e.target.value) setClearLlmKey(false);
              }}
              placeholder={
                llmPub?.hasApiKey && !clearLlmKey
                  ? '已加密保存（留空保持不变）'
                  : '输入 sk-... 或兼容服务 API Key'
              }
            />
            {llmPub?.hasApiKey && (
              <button
                type="button"
                className="pill-btn"
                onClick={() => {
                  setClearLlmKey((prev) => !prev);
                  setLlmApiKey('');
                }}
              >
                {clearLlmKey ? '撤销清除' : '清除密钥'}
              </button>
            )}
          </div>
        </label>

        {llmTest && (
          <div style={{ fontSize: 12, color: llmTest.ok ? 'var(--success)' : 'var(--danger)' }}>
            {llmTest.message}
            {llmTest.ok ? ` · ${String(llmTest.latencyMs)}ms` : ''}
          </div>
        )}
      </div>

      <div className="settings-card">
        <div className="settings-card-head">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
            <input
              type="checkbox"
              checked={effAsrEnabled}
              onChange={(e) => {
                setAsrEnabled(e.target.checked);
                setSavedNotice(false);
              }}
            />
            <span>启用 BYOK 语音转写（ASR）</span>
          </label>
          <button
            type="button"
            className="pill-btn"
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
            {state.testingKind === 'asr' ? '测试中...' : '测试连接'}
          </button>
        </div>

        <label className="settings-field">
          <span>接口协议</span>
          <select
            className="settings-input"
            value={effAsrProtocol}
            onChange={(e) => setAsrProtocol(e.target.value as AsrProtocol)}
          >
            <option value="openai_compatible">
              OpenAI Whisper 兼容（硅基流动 / Groq / OpenAI）
            </option>
            <option value="dashscope">阿里云百炼 DashScope（paraformer-v2 / sensevoice-v1）</option>
          </select>
        </label>

        <div className="settings-field-grid">
          <label className="settings-field">
            <span>Base URL</span>
            <input
              className="settings-input"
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
          <label className="settings-field">
            <span>模型名称</span>
            <input
              className="settings-input"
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
          <label className="settings-field">
            <span>默认语言（可选）</span>
            <input
              className="settings-input"
              type="text"
              value={effAsrLang}
              onChange={(e) => setAsrLanguage(e.target.value)}
              placeholder="zh / en（留空自动检测）"
            />
          </label>
        </div>

        <label className="settings-field">
          <span>API Key（本地系统密钥加密存储）</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className="settings-input"
              style={{ flex: 1 }}
              type="password"
              value={asrApiKey}
              onChange={(e) => {
                setAsrApiKey(e.target.value);
                if (e.target.value) setClearAsrKey(false);
              }}
              placeholder={
                asrPub?.hasApiKey && !clearAsrKey
                  ? '已加密保存（留空保持不变）'
                  : '输入转写服务 API Key'
              }
            />
            {asrPub?.hasApiKey && (
              <button
                type="button"
                className="pill-btn"
                onClick={() => {
                  setClearAsrKey((prev) => !prev);
                  setAsrApiKey('');
                }}
              >
                {clearAsrKey ? '撤销清除' : '清除密钥'}
              </button>
            )}
          </div>
        </label>

        {asrTest && (
          <div style={{ fontSize: 12, color: asrTest.ok ? 'var(--success)' : 'var(--danger)' }}>
            {asrTest.message}
            {asrTest.ok ? ` · ${String(asrTest.latencyMs)}ms` : ''}
          </div>
        )}
      </div>

      <div style={{ fontSize: 12, color: 'var(--muted)' }}>
        未启用或未配置 Key
        时，视频笔记会自动降级为离线结构化字幕时间轴，不影响采集与播放。填写后可直接点击「测试连接」，验证通过后再保存。
      </div>

      {state.error && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{state.error}</div>}
      {savedNotice && (
        <div style={{ color: 'var(--success)', fontSize: 12 }}>已保存 AI 与转写设置</div>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button
          type="button"
          className="primary-btn"
          disabled={state.saving}
          onClick={() => void handleSave()}
        >
          {state.saving ? '保存中...' : '保存 AI 设置'}
        </button>
      </div>
    </div>
  );
}
