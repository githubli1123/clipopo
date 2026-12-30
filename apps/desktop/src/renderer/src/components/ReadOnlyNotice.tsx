import { InfoIcon } from '@phosphor-icons/react';
import type { JSX } from 'react';
import type { ClipopoAppState } from '../hooks/clipopoAppActions.js';
import { Button } from './ui/index.js';
import styles from './ReadOnlyNotice.module.css';

export function ReadOnlyNotice({
  app,
  onLogin,
}: {
  app: ClipopoAppState;
  onLogin: () => void;
}): JSX.Element | null {
  if (app.loading) return null;
  const legacy = app.activeDoc && app.activeDoc.syncStatus !== 'synced';
  if (!app.readOnly && !legacy) return null;
  const signedOut = !app.authState?.authenticated;
  return (
    <div role="status" className={styles.notice}>
      <InfoIcon size={16} aria-hidden="true" />
      <span>
        {signedOut
          ? '登录后即可新建、编辑和剪藏。'
          : app.readOnly
            ? '暂时无法连接云端，当前只读。联网后即可编辑和新建。'
            : '这是旧版的本地文档，只能阅读。你可以在设置中导出 Markdown。'}
      </span>
      {app.readOnly && (
        <Button
          variant="ghost"
          busy={app.syncing}
          onClick={signedOut ? onLogin : () => void app.syncNow()}
        >
          {signedOut ? '登录' : '重新同步'}
        </Button>
      )}
    </div>
  );
}
