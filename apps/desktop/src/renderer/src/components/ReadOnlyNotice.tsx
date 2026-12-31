import { InfoIcon } from '@phosphor-icons/react';
import type { JSX } from 'react';
import type { ClipopoAppState } from '../hooks/clipopoAppActions.js';
import { Button } from './ui/index.js';
import styles from './ReadOnlyNotice.module.css';

export function ReadOnlyNotice({ app }: { app: ClipopoAppState }): JSX.Element | null {
  if (app.loading || !app.readOnly) return null;
  return (
    <div role="status" className={styles.notice}>
      <InfoIcon size={16} aria-hidden="true" />
      <span>暂时无法连接云端，当前只读。联网后即可编辑和新建。</span>
      <Button variant="ghost" busy={app.syncing} onClick={() => void app.syncNow()}>
        重新同步
      </Button>
    </div>
  );
}
