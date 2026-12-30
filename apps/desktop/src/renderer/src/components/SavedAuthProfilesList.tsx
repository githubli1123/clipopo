import { TrashIcon } from '@phosphor-icons/react';
import type { JSX } from 'react';
import type { SavedAuthProfileDto } from '../../../shared/ipc.js';
import { normalizeServerUrl } from '../utils/account.js';
import styles from './settings/SettingsShared.module.css';
import { Button, IconButton } from './ui/index.js';

interface SavedAuthProfilesListProps {
  readonly profiles: readonly SavedAuthProfileDto[];
  readonly activeServerUrl: string | null;
  readonly activeEmail: string | null;
  readonly disabled?: boolean;
  readonly busyProfileId: string | null;
  readonly onSwitchProfile: (profileId: string) => void;
  readonly onFillProfile: (profile: SavedAuthProfileDto) => void;
  readonly onDeleteProfile: (profileId: string) => void;
}

export function formatServerBadge(serverUrl: string): string {
  try {
    const host = new URL(serverUrl).hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
      return '本地';
    }
    return host;
  } catch {
    return serverUrl;
  }
}

export function SavedAuthProfilesList(props: SavedAuthProfilesListProps): JSX.Element | null {
  const {
    profiles,
    activeServerUrl,
    activeEmail,
    busyProfileId,
    onSwitchProfile,
    onFillProfile,
    onDeleteProfile,
  } = props;

  if (profiles.length === 0) return null;

  const normalizedActiveUrl = normalizeServerUrl(activeServerUrl);
  const normalizedActiveEmail = activeEmail?.trim().toLowerCase() ?? '';

  return (
    <div className={styles.list}>
      <div className={styles.mutedText}>已保存在这台电脑上的账号</div>
      <div className={styles.listScroll}>
        {profiles.map((profile) => {
          const isCurrent =
            Boolean(normalizedActiveEmail) &&
            normalizeServerUrl(profile.serverUrl) === normalizedActiveUrl &&
            profile.email.trim().toLowerCase() === normalizedActiveEmail;
          const isBusy = busyProfileId === profile.id;

          return (
            <div key={profile.id} className={styles.listItem}>
              <div className={styles.listMain}>
                <div className={styles.listTitleRow}>
                  <span className={styles.badge}>{formatServerBadge(profile.serverUrl)}</span>
                  <span className={styles.listTitle} title={profile.email}>
                    {profile.email}
                  </span>
                  {isCurrent && (
                    <span className={styles.badge} data-tone="success">
                      当前
                    </span>
                  )}
                </div>
                <div className={styles.listSub} title={profile.serverUrl}>
                  {profile.deviceName} · {profile.serverUrl}
                </div>
              </div>

              <div className={styles.inlineRow}>
                {profile.hasSavedPassword && !isCurrent && (
                  <Button
                    busy={isBusy}
                    disabled={props.disabled}
                    onClick={() => onSwitchProfile(profile.id)}
                  >
                    {activeEmail ? '一键切换' : '一键登录'}
                  </Button>
                )}
                <Button disabled={props.disabled} onClick={() => onFillProfile(profile)}>
                  填入
                </Button>
                <IconButton
                  size="small"
                  icon={TrashIcon}
                  label="删除此条记忆"
                  disabled={props.disabled}
                  onClick={() => onDeleteProfile(profile.id)}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
