import { TrashIcon } from '@phosphor-icons/react';
import type { JSX } from 'react';
import type { SavedAuthProfileDto } from '../../../shared/ipc.js';
import styles from './settings/SettingsShared.module.css';
import { Button, IconButton } from './ui/index.js';

interface SavedAuthProfilesListProps {
  readonly profiles: readonly SavedAuthProfileDto[];
  readonly activeServerUrl: string | null;
  readonly activeEmail: string | null;
  readonly busyProfileId: string | null;
  readonly onSwitchProfile: (profileId: string) => void;
  readonly onFillProfile: (profile: SavedAuthProfileDto) => void;
  readonly onDeleteProfile: (profileId: string) => void;
}

function normalizeUrl(raw: string | null): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin.toLowerCase()}${path === '/' ? '' : path}`;
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase();
  }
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

  const normalizedActiveUrl = normalizeUrl(activeServerUrl);
  const normalizedActiveEmail = activeEmail?.trim().toLowerCase() ?? '';

  return (
    <div className={styles.list}>
      <div className={styles.mutedText}>已保存的登录账号（本机跨实例共享）</div>
      <div className={styles.listScroll}>
        {profiles.map((profile) => {
          const isCurrent =
            Boolean(normalizedActiveEmail) &&
            normalizeUrl(profile.serverUrl) === normalizedActiveUrl &&
            profile.email.trim().toLowerCase() === normalizedActiveEmail;
          const isBusy = busyProfileId === profile.id;

          return (
            <div key={profile.id} className={styles.listItem}>
              <div className={styles.listMain}>
                <div className={styles.listTitleRow}>
                  <span className={styles.badge}>{formatServerBadge(profile.serverUrl)}</span>
                  <span className={styles.listTitle}>{profile.email}</span>
                  {isCurrent && (
                    <span className={styles.badge} data-tone="success">
                      当前
                    </span>
                  )}
                </div>
                <div className={styles.listSub}>
                  {profile.deviceName} · {profile.serverUrl}
                </div>
              </div>

              <div className={styles.inlineRow}>
                {profile.hasSavedPassword && !isCurrent && (
                  <Button
                    busy={isBusy}
                    disabled={busyProfileId !== null}
                    onClick={() => onSwitchProfile(profile.id)}
                  >
                    一键切换
                  </Button>
                )}
                <Button disabled={busyProfileId !== null} onClick={() => onFillProfile(profile)}>
                  填入
                </Button>
                <IconButton
                  size="small"
                  icon={TrashIcon}
                  label="删除此条记忆"
                  disabled={busyProfileId !== null}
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
