import { CaretLeftIcon, MagnifyingGlassIcon, XIcon } from '@phosphor-icons/react';
import { useMemo, useRef, useState, type JSX, type ReactNode } from 'react';
import type {
  AuthLoginInput,
  AuthRegisterInput,
  DesktopAuthState,
  DesktopSettingsDto,
  SavedAuthProfileDto,
  SettingsSetMirrorConfigInput,
} from '../../../../shared/ipc.js';
import { useVideoSettings } from '../../hooks/useVideoSettings.js';
import { MirrorSettingsTab } from '../MirrorSettingsTab.js';
import { Button, Dialog, IconButton } from '../ui/index.js';
import { AccountSettingsSection } from './AccountSettingsSection.js';
import { AppearanceSettings, type AppearanceProps } from './AppearanceSettings.js';
import { BrowserSettingsSection } from './BrowserSettingsSection.js';
import { DeviceSettingsSection } from './DeviceSettingsSection.js';
import type { SettingsDirtyGuard } from './settings-draft.js';
import { NAV_GROUPS, NAV_ITEMS, type SettingsSectionId } from './settings-nav.js';
import { ToolchainSettingsSection } from './ToolchainSettingsSection.js';
import { VideoSettingsSection } from './VideoSettingsSection.js';
import styles from './SettingsPage.module.css';

export type { SettingsSectionId };

type PendingAction =
  { readonly kind: 'close' } | { readonly kind: 'switch'; readonly id: SettingsSectionId };

export interface SettingsPageProps extends AppearanceProps {
  readonly toast: ReactNode;
  readonly readOnly?: boolean;
  readonly initialSection: SettingsSectionId;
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
  readonly onSetMirrorConfig: (input: SettingsSetMirrorConfigInput) => Promise<boolean>;
  readonly onPickMirrorDir: () => Promise<string | null>;
  readonly onMirrorAll: () => Promise<void>;
  readonly onCleanupOrphanBlobs: () => Promise<void>;
  readonly onDocumentsChanged?: () => void;
}

export function SettingsPage(props: SettingsPageProps): JSX.Element {
  const { initialSection, settings, authState, onClose } = props;
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const [search, setSearch] = useState('');
  const [mobileView, setMobileView] = useState<'nav' | 'detail'>('detail');
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [accountBusy, setAccountBusy] = useState(false);
  const [savingGuard, setSavingGuard] = useState(false);
  const dirtyGuardRef = useRef<SettingsDirtyGuard | null>(null);
  const videoState = useVideoSettings();

  const activeMeta = NAV_ITEMS.find((item) => item.id === section) ?? NAV_ITEMS[0]!;

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return NAV_ITEMS;
    return NAV_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q),
    );
  }, [search]);

  function applyAction(action: PendingAction): void {
    if (action.kind === 'close') {
      onClose();
      return;
    }
    setSection(action.id);
    setMobileView('detail');
  }

  function requestAction(action: PendingAction): void {
    if (accountBusy) return;
    if (action.kind === 'switch' && action.id === section) {
      setMobileView('detail');
      return;
    }
    if (dirtyGuardRef.current?.isDirty()) {
      setPendingAction(action);
      return;
    }
    applyAction(action);
  }

  async function handleSaveAndContinue(): Promise<void> {
    if (!pendingAction || savingGuard) return;
    setSavingGuard(true);
    try {
      const ok = await dirtyGuardRef.current?.save();
      setPendingAction(null);
      if (ok) applyAction(pendingAction);
    } finally {
      setSavingGuard(false);
    }
  }

  function handleDiscardAndContinue(): void {
    if (!pendingAction) return;
    dirtyGuardRef.current?.discard();
    const next = pendingAction;
    setPendingAction(null);
    applyAction(next);
  }

  const accountItem = filteredItems.find((item) => item.group === 'footer');

  return (
    <Dialog
      label="设置"
      layout="settings"
      onClose={() => requestAction({ kind: 'close' })}
      toast={props.toast}
    >
      <div className={styles.shell} data-mobile-view={mobileView}>
        <aside className={styles.nav} aria-label="设置导航" inert={accountBusy}>
          <div className={styles.searchWrap}>
            <MagnifyingGlassIcon size={14} className={styles.searchIcon} aria-hidden="true" />
            <input
              type="text"
              className={styles.searchInput}
              aria-label="搜索设置"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索设置"
            />
          </div>

          <nav className={styles.navGroups} aria-label="设置分类">
            {NAV_GROUPS.map((group) => {
              const items = filteredItems.filter((item) => item.group === group.key);
              if (items.length === 0) return null;
              return (
                <div key={group.key} className={styles.navGroup}>
                  <div className={styles.navGroupLabel}>{group.label}</div>
                  {items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      data-initial-focus={section === item.id || undefined}
                      aria-current={section === item.id ? 'page' : undefined}
                      className={styles.navItem}
                      data-active={section === item.id || undefined}
                      onClick={() => requestAction({ kind: 'switch', id: item.id })}
                    >
                      {item.icon}
                      <span>{item.label}</span>
                    </button>
                  ))}
                </div>
              );
            })}
            {filteredItems.length === 0 && <div className={styles.navEmpty}>没有匹配的设置项</div>}
          </nav>

          <div className={styles.navFooter}>
            {settings?.instanceName && (
              <span className={styles.instanceBadge}>{settings.instanceName}</span>
            )}
            {accountItem && (
              <button
                type="button"
                data-initial-focus={section === 'account' || undefined}
                aria-current={section === 'account' ? 'page' : undefined}
                className={styles.navItem}
                data-active={section === 'account' || undefined}
                onClick={() => requestAction({ kind: 'switch', id: 'account' })}
              >
                {accountItem.icon}
                <span className={styles.accountMeta}>
                  <span>{authState?.authenticated ? '账号' : accountItem.label}</span>
                  {authState?.authenticated && authState.user?.email && (
                    <span className={styles.accountSub}>{authState.user.email}</span>
                  )}
                </span>
              </button>
            )}
          </div>
        </aside>

        <section className={styles.content}>
          <header className={styles.header}>
            <div className={styles.headerInner}>
              <Button
                variant="ghost"
                icon={CaretLeftIcon}
                className={styles.backBtn}
                disabled={accountBusy}
                onClick={() => setMobileView('nav')}
              >
                返回分类
              </Button>
              <h2 className={styles.title}>{activeMeta.label}</h2>
              <p className={styles.desc}>{activeMeta.description}</p>
            </div>
            <IconButton
              onClick={() => requestAction({ kind: 'close' })}
              className={styles.close}
              disabled={accountBusy}
              label="关闭设置"
              icon={XIcon}
            />
          </header>

          <div className={styles.body} key={section}>
            <div className={styles.bodyInner}>
              {section === 'devices' &&
                (props.authState?.device ? (
                  <DeviceSettingsSection
                    key={props.authState.device.id}
                    deviceId={props.authState.device.id}
                  />
                ) : (
                  <p>请先登录以管理设备。</p>
                ))}
              {section === 'appearance' && (
                <AppearanceSettings
                  appearance={props.appearance}
                  onAppearanceChange={props.onAppearanceChange}
                />
              )}
              {section === 'account' && props.authState && (
                <AccountSettingsSection
                  authState={props.authState}
                  authProfiles={props.authProfiles}
                  onBusyChange={setAccountBusy}
                  onClose={() => requestAction({ kind: 'close' })}
                  onRegister={props.onRegister}
                  onLogin={props.onLogin}
                  onLoginWithProfile={props.onLoginWithProfile}
                  onDeleteAuthProfile={props.onDeleteAuthProfile}
                  onLogout={props.onLogout}
                  onSyncNow={props.onSyncNow}
                />
              )}
              {section === 'sync' && (
                <MirrorSettingsTab
                  readOnly={props.readOnly}
                  settings={props.settings}
                  dirtyGuardRef={dirtyGuardRef}
                  onSetMirrorConfig={props.onSetMirrorConfig}
                  onPickMirrorDir={props.onPickMirrorDir}
                  onMirrorAll={props.onMirrorAll}
                  onCleanupOrphanBlobs={props.onCleanupOrphanBlobs}
                  onDocumentsChanged={props.onDocumentsChanged}
                />
              )}
              {section === 'browser' && <BrowserSettingsSection />}
              {section === 'video' && (
                <VideoSettingsSection state={videoState} dirtyGuardRef={dirtyGuardRef} />
              )}
              {section === 'toolchain' && (
                <ToolchainSettingsSection state={videoState} dirtyGuardRef={dirtyGuardRef} />
              )}
            </div>
          </div>
        </section>
      </div>

      {pendingAction && (
        <Dialog
          label="未保存的更改"
          onClose={() => {
            if (!savingGuard) setPendingAction(null);
          }}
        >
          <div className={styles.confirm}>
            <h2>有未保存的更改</h2>
            <p>离开当前设置前，请选择保存、放弃或继续编辑。</p>
            <div className={styles.confirmActions}>
              <Button
                data-initial-focus
                disabled={savingGuard}
                onClick={() => setPendingAction(null)}
              >
                继续编辑
              </Button>
              <Button variant="danger" disabled={savingGuard} onClick={handleDiscardAndContinue}>
                放弃更改
              </Button>
              <Button
                variant="primary"
                busy={savingGuard}
                onClick={() => void handleSaveAndContinue()}
              >
                保存更改
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </Dialog>
  );
}
