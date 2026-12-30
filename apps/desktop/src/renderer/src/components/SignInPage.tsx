import { WarningCircleIcon } from '@phosphor-icons/react';
import { useState, type JSX } from 'react';
import { useAccountActions, type DesktopSession } from '../hooks/useDesktopSession.js';
import { useMarkdownTransfer } from '../hooks/useMarkdownTransfer.js';
import { LegacyBackupSection } from './MarkdownTransferSection.js';
import { AccountSettingsSection } from './settings/AccountSettingsSection.js';
import shared from './settings/SettingsShared.module.css';
import { Button } from './ui/index.js';
import styles from './SignInPage.module.css';

function SignInForm({ session }: { session: DesktopSession }): JSX.Element | null {
  const [message, setMessage] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const account = useAccountActions(session, setMessage);
  const transfer = useMarkdownTransfer();
  if (!session.authState) return null;
  return (
    <>
      <div>
        <h1 className={styles.title}>欢迎使用 Clipopo</h1>
        <p className={styles.subtitle}>登录后即可剪藏网页、写笔记，在多台设备上阅读。</p>
      </div>
      {message && (
        <div className={shared.notice} role="status">
          {message}
        </div>
      )}
      <AccountSettingsSection
        authState={session.authState}
        authProfiles={account.authProfiles}
        disabled={transfer.busyAction !== null}
        onBusyChange={setAuthBusy}
        onRegister={account.register}
        onLogin={account.login}
        onLoginWithProfile={account.loginWithProfile}
        onDeleteAuthProfile={account.deleteAuthProfile}
      />
      <LegacyBackupSection transfer={transfer} disabled={authBusy} />
    </>
  );
}

export function SignInPage({ session }: { session: DesktopSession }): JSX.Element {
  return (
    <main className={styles.page}>
      <div className={styles.drag} />
      <div className={styles.scroll}>
        <div className={styles.content}>
          {session.authState ? (
            <SignInForm session={session} />
          ) : session.error ? (
            <>
              <div className={shared.notice} data-tone="danger" role="alert">
                <WarningCircleIcon size={16} aria-hidden="true" />
                {session.error}
              </div>
              <Button onClick={() => void session.restore()}>重新读取登录状态</Button>
            </>
          ) : (
            <div role="status" className="workspace-loading">
              正在读取登录状态…
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
