import { useState, type FormEvent, type JSX } from 'react';
import type {
  AuthLoginInput,
  AuthRegisterInput,
  DesktopAuthState,
  DesktopSettingsDto,
  SavedAuthProfileDto,
} from '../../../../shared/ipc.js';
import { SavedAuthProfilesList } from '../SavedAuthProfilesList.js';
import { Button, SegmentedControl, Switch } from '../ui/index.js';
import styles from './SettingsShared.module.css';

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
    if (ok) onClose();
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
    <div className={styles.stack}>
      {authProfiles.length > 0 && (
        <section className={styles.groupSection}>
          <h3 className={styles.groupTitle}>已记忆账号</h3>
          <div className={styles.cardPadded}>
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
        </section>
      )}

      {!showAuthForm && authState?.authenticated ? (
        <section className={styles.groupSection}>
          <h3 className={styles.groupTitle}>当前会话</h3>
          <div className={styles.card}>
            <div className={styles.rowCompact}>
              <span className={styles.rowHint}>账号</span>
              <span className={styles.rowTitle}>{authState.user?.email}</span>
            </div>
            <div className={styles.rowCompact}>
              <span className={styles.rowHint}>设备</span>
              <span className={styles.rowTitle}>{authState.device?.name}</span>
            </div>
            <div className={styles.rowCompact}>
              <span className={styles.rowHint}>云端地址</span>
              <span className={styles.monoHint}>{authState.serverUrl}</span>
            </div>
          </div>
          <div className={styles.actions}>
            <Button onClick={() => setShowSwitchForm(true)}>切换其他账号</Button>
            <Button onClick={() => void onSyncNow()}>立即同步</Button>
            <Button variant="danger" onClick={() => void onLogout()}>
              退出登录
            </Button>
          </div>
        </section>
      ) : (
        <section className={styles.groupSection}>
          <h3 className={styles.groupTitle}>
            {authMode === 'register' ? '注册新账号' : '登录云端'}
          </h3>
          <form className={styles.cardPadded} onSubmit={(e) => void handleAuthSubmit(e)}>
            <div className={styles.actionsBetween}>
              <SegmentedControl<'login' | 'register'>
                label="认证方式"
                value={authMode}
                onChange={setAuthMode}
                options={[
                  ['login', '登录'],
                  ['register', '注册新账号'],
                ]}
              />
              {authState?.authenticated && (
                <Button variant="ghost" onClick={() => setShowSwitchForm(false)}>
                  返回当前账号
                </Button>
              )}
            </div>

            <label className={styles.field}>
              <span>云端服务地址</span>
              <input
                className={styles.input}
                type="url"
                required
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder="http://127.0.0.1:8788"
              />
            </label>
            <div className={styles.fieldGrid}>
              <label className={styles.field}>
                <span>邮箱</span>
                <input
                  className={styles.input}
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                />
              </label>
              <label className={styles.field}>
                <span>密码</span>
                <input
                  className={styles.input}
                  type="password"
                  required
                  minLength={authMode === 'register' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={authMode === 'register' ? '至少 8 位' : '输入密码'}
                />
              </label>
            </div>
            <div className={styles.fieldGrid}>
              <label className={styles.field}>
                <span>设备名称</span>
                <input
                  className={styles.input}
                  type="text"
                  required
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder="Desktop Device"
                />
              </label>
              {authMode === 'register' && (
                <label className={styles.field}>
                  <span>邀请码（可选）</span>
                  <input
                    className={styles.input}
                    type="text"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    placeholder="如服务端开启则必填"
                  />
                </label>
              )}
            </div>

            <div className={styles.actionsBetween}>
              <span className={styles.mutedText}>记住密码（系统密钥加密保存，本机多实例共享）</span>
              <Switch label="记住密码" checked={rememberPassword} onChange={setRememberPassword} />
            </div>

            <div className={styles.actions}>
              <Button onClick={onClose}>取消</Button>
              <Button type="submit" variant="primary">
                {authMode === 'register' ? '注册并连接' : '登录并同步'}
              </Button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}
