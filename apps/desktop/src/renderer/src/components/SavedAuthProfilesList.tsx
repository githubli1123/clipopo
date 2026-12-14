import { Trash2 } from 'lucide-react';
import type { JSX } from 'react';
import type { SavedAuthProfileDto } from '../../../shared/ipc.js';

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
  if (!raw) {
    return '';
  }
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

  if (profiles.length === 0) {
    return null;
  }

  const normalizedActiveUrl = normalizeUrl(activeServerUrl);
  const normalizedActiveEmail = activeEmail?.trim().toLowerCase() ?? '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)' }}>
        已保存的登录账号（本机跨实例共享）
      </div>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          maxHeight: 170,
          overflowY: 'auto',
        }}
      >
        {profiles.map((profile) => {
          const isCurrent =
            Boolean(normalizedActiveEmail) &&
            normalizeUrl(profile.serverUrl) === normalizedActiveUrl &&
            profile.email.trim().toLowerCase() === normalizedActiveEmail;
          const isBusy = busyProfileId === profile.id;

          return (
            <div key={profile.id} className="profile-row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className="profile-badge">{formatServerBadge(profile.serverUrl)}</span>
                  <span
                    style={{
                      fontWeight: 600,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {profile.email}
                  </span>
                  {isCurrent && (
                    <span
                      className="profile-badge"
                      style={{ color: 'var(--success)', borderColor: 'var(--success)' }}
                    >
                      当前
                    </span>
                  )}
                </div>
                <div
                  style={{
                    fontSize: 11,
                    color: 'var(--muted)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    marginTop: 2,
                  }}
                >
                  {profile.deviceName} · {profile.serverUrl}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                {profile.hasSavedPassword && !isCurrent && (
                  <button
                    type="button"
                    className="pill-btn"
                    disabled={busyProfileId !== null}
                    onClick={() => onSwitchProfile(profile.id)}
                    style={{ padding: '4px 8px', fontSize: 11 }}
                  >
                    {isBusy ? '切换中...' : '一键切换'}
                  </button>
                )}
                <button
                  type="button"
                  className="pill-btn"
                  disabled={busyProfileId !== null}
                  onClick={() => onFillProfile(profile)}
                  style={{ padding: '4px 8px', fontSize: 11 }}
                >
                  填入
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={busyProfileId !== null}
                  onClick={() => onDeleteProfile(profile.id)}
                  title="删除此条记忆"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
