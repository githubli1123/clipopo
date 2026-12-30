import { useRef, useState, type FormEvent, type JSX } from 'react';
import type {
  AuthLoginInput,
  AuthRegisterInput,
  DesktopAuthState,
  SavedAuthProfileDto,
} from '../../../../shared/ipc.js';
import { SavedAuthProfilesList } from '../SavedAuthProfilesList.js';
import { Button, Input, SegmentedControl, Switch } from '../ui/index.js';
import styles from './SettingsShared.module.css';

interface AccountSettingsSectionProps {
  readonly authState: DesktopAuthState;
  readonly authProfiles: readonly SavedAuthProfileDto[];
  readonly disabled?: boolean;
  readonly onBusyChange?: (busy: boolean) => void;
  readonly onClose?: () => void;
  readonly onRegister: (input: AuthRegisterInput) => Promise<boolean>;
  readonly onLogin: (input: AuthLoginInput) => Promise<boolean>;
  readonly onLoginWithProfile: (profileId: string) => Promise<boolean>;
  readonly onDeleteAuthProfile: (profileId: string) => Promise<void>;
  readonly onLogout?: () => Promise<void>;
  readonly onSyncNow?: () => Promise<void>;
}

export function AccountSettingsSection(props: AccountSettingsSectionProps): JSX.Element {
  const { authState, authProfiles, onClose, onLogout, onSyncNow } = props;
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [showSwitchForm, setShowSwitchForm] = useState(false);
  const [pending, setPending] = useState<
    'submit' | 'logout' | 'sync' | 'delete' | { profile: string } | null
  >(null);
  const [serverUrl, setServerUrl] = useState(authState.serverUrl);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [deviceName, setDeviceName] = useState('Desktop Device');
  const [inviteCode, setInviteCode] = useState('');
  const [rememberPassword, setRememberPassword] = useState(true);
  const passwordRef = useRef<HTMLInputElement>(null);
  const busy = pending !== null || props.disabled;

  async function run(action: NonNullable<typeof pending>, request: () => Promise<boolean | void>) {
    if (busy) return;
    setPending(action);
    props.onBusyChange?.(true);
    try {
      if (await request()) onClose?.();
    } finally {
      setPending(null);
      props.onBusyChange?.(false);
    }
  }

  function handleAuthSubmit(e: FormEvent): void {
    e.preventDefault();
    const input = {
      serverUrl: serverUrl.trim(),
      email: email.trim(),
      password,
      deviceName: deviceName.trim(),
      rememberPassword,
    };
    void run('submit', () =>
      authMode === 'register'
        ? props.onRegister({ ...input, inviteCode: inviteCode.trim() || undefined })
        : props.onLogin(input),
    );
  }

  function handleFillProfile(profile: SavedAuthProfileDto): void {
    setAuthMode('login');
    setServerUrl(profile.serverUrl);
    setEmail(profile.email);
    setDeviceName(profile.deviceName);
    setPassword('');
    setInviteCode('');
    setRememberPassword(profile.hasSavedPassword);
    setShowSwitchForm(true);
    passwordRef.current?.focus();
  }

  return (
    <div className={styles.stack}>
      {authProfiles.length > 0 && (
        <section className={styles.cardPadded} aria-label="已保存的账号">
          <SavedAuthProfilesList
            profiles={authProfiles}
            activeServerUrl={authState.authenticated ? authState.serverUrl : null}
            activeEmail={authState.user?.email ?? null}
            disabled={busy}
            busyProfileId={pending && typeof pending === 'object' ? pending.profile : null}
            onSwitchProfile={(id) => void run({ profile: id }, () => props.onLoginWithProfile(id))}
            onFillProfile={handleFillProfile}
            onDeleteProfile={(id) => void run('delete', () => props.onDeleteAuthProfile(id))}
          />
        </section>
      )}

      {authState.authenticated && !showSwitchForm ? (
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
            <Button disabled={busy} onClick={() => setShowSwitchForm(true)}>
              切换其他账号
            </Button>
            {onSyncNow && (
              <Button
                busy={pending === 'sync'}
                disabled={busy}
                onClick={() => void run('sync', onSyncNow)}
              >
                立即同步
              </Button>
            )}
            {onLogout && (
              <Button
                variant="danger"
                busy={pending === 'logout'}
                disabled={busy}
                onClick={() => void run('logout', onLogout)}
              >
                退出登录
              </Button>
            )}
          </div>
        </section>
      ) : (
        <form
          className={styles.cardPadded}
          onSubmit={handleAuthSubmit}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault();
          }}
        >
          <div className={styles.actionsBetween}>
            <SegmentedControl<'login' | 'register'>
              label="认证方式"
              value={authMode}
              disabled={busy}
              stretch={!authState.authenticated}
              onChange={setAuthMode}
              options={[
                ['login', '登录'],
                ['register', '注册新账号'],
              ]}
            />
            {authState.authenticated && (
              <Button variant="ghost" disabled={busy} onClick={() => setShowSwitchForm(false)}>
                返回当前账号
              </Button>
            )}
          </div>
          <Input
            label="云端服务地址"
            type="url"
            required
            disabled={busy}
            value={serverUrl}
            onChange={(e) => {
              setServerUrl(e.target.value);
              setPassword('');
              setInviteCode('');
            }}
            placeholder="https://example.com"
          />
          <div className={styles.fieldGrid}>
            <Input
              label="邮箱"
              type="email"
              autoComplete="username"
              required
              disabled={busy}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
            />
            <Input
              ref={passwordRef}
              label="密码"
              type="password"
              autoComplete={authMode === 'register' ? 'new-password' : 'current-password'}
              required
              disabled={busy}
              minLength={authMode === 'register' ? 8 : 1}
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={authMode === 'register' ? '至少 8 位' : '输入密码'}
            />
          </div>
          <div className={authMode === 'register' ? styles.fieldGrid : undefined}>
            <Input
              label="设备名称"
              required
              disabled={busy}
              maxLength={100}
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
              placeholder="这台电脑的名称"
            />
            {authMode === 'register' && (
              <Input
                label="邀请码（可选）"
                disabled={busy}
                maxLength={128}
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                placeholder="服务器要求邀请时填写"
              />
            )}
          </div>
          <div className={styles.actionsBetween}>
            <span className={styles.mutedText}>记住密码（加密保存在本机）</span>
            <Switch
              label="记住密码"
              disabled={busy}
              checked={rememberPassword}
              onChange={setRememberPassword}
            />
          </div>
          <div className={onClose ? styles.actions : styles.submit}>
            {onClose && (
              <Button disabled={busy} onClick={onClose}>
                取消
              </Button>
            )}
            <Button type="submit" variant="primary" busy={pending === 'submit'} disabled={busy}>
              {authMode === 'register' ? '注册并连接' : '登录并同步'}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
