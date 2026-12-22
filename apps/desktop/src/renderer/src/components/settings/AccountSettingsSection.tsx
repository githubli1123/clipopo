import { useState, type FormEvent, type JSX } from 'react';
import type {
  AuthLoginInput,
  AuthRegisterInput,
  DesktopAuthState,
  DesktopSettingsDto,
  SavedAuthProfileDto,
} from '../../../../shared/ipc.js';
import { SavedAuthProfilesList } from '../SavedAuthProfilesList.js';

interface AccountSettingsSectionProps {
  readonly authState: DesktopAuthState | null;
  readonly settings: DesktopSettingsDto | null;
  readonly authProfiles: readonly SavedAuthProfileDto[];
  readonly onClose: () => void;
  readonly onRegister: (input: AuthRegisterInput) => Promise<boolean>;
  readonly onLogin: (input: AuthLoginInput) => Promise<boolean>;
  readonly onLoginWithProfile: (profileId: string) => Promise<boolean>;
  readonly onDeleteAuthProfile: (profileId: string) => Promise<void>;
  readonly onLogout: () => Promise<void>;
  readonly onSyncNow: () => Promise<void>;
}

export function AccountSettingsSection(props: AccountSettingsSectionProps): JSX.Element {
  const {
    authState,
    settings,
    authProfiles,
    onClose,
    onRegister,
    onLogin,
    onLoginWithProfile,
    onDeleteAuthProfile,
    onLogout,
    onSyncNow,
  } = props;

  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [showSwitchForm, setShowSwitchForm] = useState(false);
  const [busyProfileId, setBusyProfileId] = useState<string | null>(null);
  const [serverUrl, setServerUrl] = useState(
    authState?.serverUrl ?? settings?.serverUrl ?? 'http://127.0.0.1:8788',
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [deviceName, setDeviceName] = useState('Desktop Device');
  const [inviteCode, setInviteCode] = useState('');
  const [rememberPassword, setRememberPassword] = useState(true);

  async function handleAuthSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    const ok =
      authMode === 'register'
        ? await onRegister({
            serverUrl,
            email,
            password,
            deviceName,
            inviteCode: inviteCode.trim() || undefined,
            rememberPassword,
          })
        : await onLogin({ serverUrl, email, password, deviceName, rememberPassword });
    if (ok) {
      onClose();
    }
  }

  async function handleSwitchProfile(profileId: string): Promise<void> {
    setBusyProfileId(profileId);
    try {
      const ok = await onLoginWithProfile(profileId);
      if (ok) onClose();
    } finally {
      setBusyProfileId(null);
    }
  }

  function handleFillProfile(profile: SavedAuthProfileDto): void {
    setAuthMode('login');
    setServerUrl(profile.serverUrl);
    setEmail(profile.email);
    setDeviceName(profile.deviceName);
    setPassword('');
    setRememberPassword(profile.hasSavedPassword);
    setShowSwitchForm(true);
  }

  const showAuthForm = !authState?.authenticated || showSwitchForm;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {authProfiles.length > 0 && (
        <div className="settings-card">
          <div className="settings-card-title">已记忆账号</div>
          <SavedAuthProfilesList
            profiles={authProfiles}
            activeServerUrl={authState?.authenticated ? authState.serverUrl : null}
            activeEmail={authState?.authenticated ? (authState.user?.email ?? null) : null}
            busyProfileId={busyProfileId}
            onSwitchProfile={(id) => void handleSwitchProfile(id)}
            onFillProfile={handleFillProfile}
            onDeleteProfile={(id) => void onDeleteAuthProfile(id)}
          />
        </div>
      )}

      {!showAuthForm && authState?.authenticated ? (
        <div className="settings-card">
          <div className="settings-card-title">当前会话</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            <div>账号：{authState.user?.email}</div>
            <div>设备：{authState.device?.name}</div>
            <div style={{ color: 'var(--muted)', fontSize: 12 }}>
              云端地址：{authState.serverUrl}
            </div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
            <button type="button" className="pill-btn" onClick={() => setShowSwitchForm(true)}>
              切换其他账号
            </button>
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
        <form className="settings-card" onSubmit={(e) => void handleAuthSubmit(e)}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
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
            {authState?.authenticated && (
              <button type="button" className="pill-btn" onClick={() => setShowSwitchForm(false)}>
                返回当前账号
              </button>
            )}
          </div>

          <input
            className="settings-input"
            type="url"
            required
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            placeholder="http://127.0.0.1:8788"
          />
          <input
            className="settings-input"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="邮箱"
          />
          <input
            className="settings-input"
            type="password"
            required
            minLength={authMode === 'register' ? 8 : 1}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={authMode === 'register' ? '密码（至少 8 位）' : '密码'}
          />
          <input
            className="settings-input"
            type="text"
            required
            value={deviceName}
            onChange={(e) => setDeviceName(e.target.value)}
            placeholder="设备名称"
          />
          {authMode === 'register' && (
            <input
              className="settings-input"
              type="text"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
              placeholder="邀请码（如服务端开启）"
            />
          )}

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              color: 'var(--muted)',
              fontSize: 12,
            }}
          >
            <input
              type="checkbox"
              checked={rememberPassword}
              onChange={(e) => setRememberPassword(e.target.checked)}
            />
            <span>记住密码（系统密钥加密保存，本机多实例共享）</span>
          </label>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="pill-btn" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="primary-btn">
              {authMode === 'register' ? '注册并连接' : '登录并同步'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
