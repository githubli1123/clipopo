import type { EffectiveSyncPolicy } from '@clipopo/shared';
import { FolderOpen, X } from 'lucide-react';
import { useState, type FormEvent, type JSX } from 'react';
import type {
  AuthLoginInput,
  AuthRegisterInput,
  DesktopAuthState,
  DesktopSettingsDto,
  SettingsSetMirrorConfigInput,
} from '../../../shared/ipc.js';

interface AuthSettingsModalProps {
  readonly initialTab: 'auth' | 'mirror';
  readonly authState: DesktopAuthState | null;
  readonly settings: DesktopSettingsDto | null;
  readonly onClose: () => void;
  readonly onRegister: (input: AuthRegisterInput) => Promise<boolean>;
  readonly onLogin: (input: AuthLoginInput) => Promise<boolean>;
  readonly onLogout: () => Promise<void>;
  readonly onSyncNow: () => Promise<void>;
  readonly onSetDefaultPolicy: (policy: EffectiveSyncPolicy) => Promise<void>;
  readonly onSetMirrorConfig: (input: SettingsSetMirrorConfigInput) => Promise<void>;
  readonly onPickMirrorDir: () => Promise<string | null>;
  readonly onMirrorAll: () => Promise<void>;
  readonly onCleanupOrphanBlobs: () => Promise<void>;
}

export function AuthSettingsModal(props: AuthSettingsModalProps): JSX.Element {
  const {
    initialTab,
    authState,
    settings,
    onClose,
    onRegister,
    onLogin,
    onLogout,
    onSyncNow,
    onSetDefaultPolicy,
    onSetMirrorConfig,
    onPickMirrorDir,
    onMirrorAll,
    onCleanupOrphanBlobs,
  } = props;

  const [tab, setTab] = useState<'auth' | 'mirror'>(initialTab);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [serverUrl, setServerUrl] = useState(
    authState?.serverUrl ?? settings?.serverUrl ?? 'http://127.0.0.1:8787',
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [deviceName, setDeviceName] = useState('Desktop Device');
  const [mirrorEnabled, setMirrorEnabled] = useState(settings?.mirrorEnabled ?? false);
  const [mirrorTargetDir, setMirrorTargetDir] = useState(settings?.mirrorTargetDir ?? '');

  async function handleAuthSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    const ok =
      authMode === 'register'
        ? await onRegister({ serverUrl, email, password, deviceName })
        : await onLogin({ serverUrl, email, password, deviceName });
    if (ok) {
      onClose();
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="sidebar-head">
          <span style={{ fontWeight: 700, fontSize: 13 }}>账号、同步与镜像设置</span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div
          style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14, fontSize: 12 }}
        >
          <div className="segmented-tabs" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <button
              type="button"
              className={`segmented-tab ${tab === 'auth' ? 'active' : ''}`}
              onClick={() => setTab('auth')}
            >
              账号与云端
            </button>
            <button
              type="button"
              className={`segmented-tab ${tab === 'mirror' ? 'active' : ''}`}
              onClick={() => setTab('mirror')}
            >
              同步与 Obsidian 镜像
            </button>
          </div>

          {tab === 'auth' ? (
            authState?.authenticated ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    border: '1px solid var(--border)',
                    background: 'var(--sidebar)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  }}
                >
                  <div>账号：{authState.user?.email}</div>
                  <div>设备：{authState.device?.name}</div>
                  <div style={{ color: 'var(--muted)' }}>云端地址：{authState.serverUrl}</div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button type="button" className="pill-btn" onClick={() => void onSyncNow()}>
                    立即同步
                  </button>
                  <button
                    type="button"
                    className="pill-btn"
                    style={{ color: 'var(--danger)' }}
                    onClick={() => void onLogout()}
                  >
                    退出登录
                  </button>
                </div>
              </div>
            ) : (
              <form
                onSubmit={(e) => void handleAuthSubmit(e)}
                style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
              >
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="pill-btn"
                    style={
                      authMode === 'login'
                        ? { borderColor: 'var(--accent)', color: 'var(--accent)' }
                        : undefined
                    }
                    onClick={() => setAuthMode('login')}
                  >
                    登录
                  </button>
                  <button
                    type="button"
                    className="pill-btn"
                    style={
                      authMode === 'register'
                        ? { borderColor: 'var(--accent)', color: 'var(--accent)' }
                        : undefined
                    }
                    onClick={() => setAuthMode('register')}
                  >
                    注册新账号
                  </button>
                </div>

                <input
                  type="url"
                  required
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="http://127.0.0.1:8787"
                  style={{
                    padding: '7px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg)',
                  }}
                />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="邮箱"
                  style={{
                    padding: '7px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg)',
                  }}
                />
                <input
                  type="password"
                  required
                  minLength={authMode === 'register' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={authMode === 'register' ? '密码（至少 8 位）' : '密码'}
                  style={{
                    padding: '7px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg)',
                  }}
                />
                <input
                  type="text"
                  required
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder="设备名称"
                  style={{
                    padding: '7px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg)',
                  }}
                />

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button type="button" className="pill-btn" onClick={onClose}>
                    取消
                  </button>
                  <button type="submit" className="primary-btn">
                    {authMode === 'register' ? '注册并连接' : '登录并同步'}
                  </button>
                </div>
              </form>
            )
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontWeight: 600 }}>默认同步策略</span>
                <select
                  value={settings?.defaultSyncPolicy ?? 'cloud_sync'}
                  onChange={(e) => void onSetDefaultPolicy(e.target.value as EffectiveSyncPolicy)}
                  style={{
                    padding: '7px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg)',
                  }}
                >
                  <option value="cloud_sync">默认云同步 (cloud_sync)</option>
                  <option value="local_only">默认仅本地 (local_only)</option>
                </select>
              </label>

              <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <input
                    type="checkbox"
                    checked={mirrorEnabled}
                    onChange={(e) => setMirrorEnabled(e.target.checked)}
                  />
                  <span style={{ fontWeight: 600 }}>开启 Obsidian 单向 MD 镜像（方案 A+）</span>
                </label>

                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="text"
                    value={mirrorTargetDir}
                    onChange={(e) => setMirrorTargetDir(e.target.value)}
                    placeholder="选择本地导出目录，如 D:\Obsidian\Clipopo"
                    style={{
                      flex: 1,
                      padding: '7px 10px',
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      background: 'var(--bg)',
                    }}
                  />
                  <button
                    type="button"
                    className="pill-btn"
                    onClick={() => {
                      void onPickMirrorDir().then((picked) => {
                        if (picked) setMirrorTargetDir(picked);
                      });
                    }}
                  >
                    <FolderOpen size={13} />
                    <span>选择</span>
                  </button>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
                  <button type="button" className="pill-btn" onClick={() => void onMirrorAll()}>
                    立即全量镜像
                  </button>
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={() =>
                      void onSetMirrorConfig({
                        enabled: mirrorEnabled,
                        targetDir: mirrorTargetDir,
                      })
                    }
                  >
                    保存镜像配置
                  </button>
                </div>
              </div>

              <div
                style={{
                  borderTop: '1px solid var(--border)',
                  paddingTop: 12,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <div>
                  <div style={{ fontWeight: 600 }}>本地媒体缓存清理</div>
                  <div style={{ color: 'var(--muted)' }}>
                    安全清理所有账号已删除或不再被引用的本地视频/图片缓存
                  </div>
                </div>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => void onCleanupOrphanBlobs()}
                >
                  立即清理
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
