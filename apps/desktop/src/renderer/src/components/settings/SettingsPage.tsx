import { Film, FolderSync, Globe, Palette, Sparkles, User, Wrench, X } from 'lucide-react';
import { useState, type JSX, type ReactNode } from 'react';
import type {
  AuthLoginInput,
  AuthRegisterInput,
  DesktopAuthState,
  DesktopSettingsDto,
  SavedAuthProfileDto,
  SettingsSetMirrorConfigInput,
} from '../../../../shared/ipc.js';
import { Dialog, IconButton } from '../ui/index.js';
import { AppearanceSettings, type AppearanceProps } from './AppearanceSettings.js';
import { useVideoSettings } from '../../hooks/useVideoSettings.js';
import { MirrorSettingsTab } from '../MirrorSettingsTab.js';
import { AccountSettingsSection } from './AccountSettingsSection.js';
import { AiProvidersSettingsSection } from './AiProvidersSettingsSection.js';
import { BrowserSettingsSection } from './BrowserSettingsSection.js';
import { ToolchainSettingsSection } from './ToolchainSettingsSection.js';
import { VideoSettingsSection } from './VideoSettingsSection.js';

export type SettingsSectionId =
  'appearance' | 'account' | 'sync' | 'browser' | 'video' | 'ai' | 'toolchain';

interface NavItemMeta {
  readonly id: SettingsSectionId;
  readonly label: string;
  readonly description: string;
  readonly icon: JSX.Element;
}

const NAV_ITEMS: readonly NavItemMeta[] = [
  {
    id: 'appearance',
    label: '外观',
    description: '选择此设备的主题、界面密度和阅读样式。',
    icon: <Palette size={15} />,
  },
  {
    id: 'account',
    label: '账号与云端',
    description: '登录、多设备账号记忆与云端服务地址',
    icon: <User size={15} />,
  },
  {
    id: 'sync',
    label: '同步与镜像',
    description: '本地 Markdown 副本与缓存清理',
    icon: <FolderSync size={15} />,
  },
  {
    id: 'browser',
    label: '浏览器与站点登录',
    description: '管理登录态、人机验证凭证与访客 Cookie（图文与视频剪藏共享）',
    icon: <Globe size={15} />,
  },
  {
    id: 'video',
    label: '视频与采集',
    description: '设置采集预设、资源使用限制和网络代理',
    icon: <Film size={15} />,
  },
  {
    id: 'ai',
    label: 'AI 与转写',
    description: 'BYOK 摘要与语音转写，支持阿里云百炼和 OpenAI 兼容服务',
    icon: <Sparkles size={15} />,
  },
  {
    id: 'toolchain',
    label: '工具链',
    description: 'ffmpeg、ffprobe、yt-dlp 与 JS 运行时状态检测和路径覆盖',
    icon: <Wrench size={15} />,
  },
];

export interface SettingsPageProps extends AppearanceProps {
  readonly toast: ReactNode;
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
  readonly onSetMirrorConfig: (input: SettingsSetMirrorConfigInput) => Promise<void>;
  readonly onPickMirrorDir: () => Promise<string | null>;
  readonly onMirrorAll: () => Promise<void>;
  readonly onCleanupOrphanBlobs: () => Promise<void>;
}

export function SettingsPage(props: SettingsPageProps): JSX.Element {
  const { initialSection, settings, onClose } = props;
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const videoState = useVideoSettings();
  const activeMeta = NAV_ITEMS.find((item) => item.id === section) ?? NAV_ITEMS[0];

  return (
    <Dialog label="设置" layout="settings" onClose={onClose} toast={props.toast}>
      <div className="settings-shell" data-section={section}>
        <aside className="settings-nav">
          <div className="settings-nav-header">
            <span className="settings-nav-title">设置</span>
            {settings?.instanceName && (
              <span className="instance-badge">{settings.instanceName}</span>
            )}
          </div>
          <nav className="settings-nav-list" aria-label="设置分类">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                data-initial-focus={section === item.id || undefined}
                aria-current={section === item.id ? 'page' : undefined}
                type="button"
                className={`settings-nav-item ${section === item.id ? 'active' : ''}`}
                onClick={() => setSection(item.id)}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </aside>

        <section className="settings-content">
          <header className="settings-content-header">
            <div>
              <h2 className="settings-section-title">{activeMeta?.label}</h2>
              <p className="settings-section-desc">{activeMeta?.description}</p>
            </div>
            <IconButton onClick={onClose} label="关闭设置" icon={X} />
          </header>

          <div className="settings-content-body" key={section}>
            {section === 'appearance' && (
              <AppearanceSettings
                appearance={props.appearance}
                onAppearanceChange={props.onAppearanceChange}
              />
            )}
            {section === 'account' && (
              <AccountSettingsSection
                authState={props.authState}
                settings={props.settings}
                authProfiles={props.authProfiles}
                onClose={props.onClose}
                onRegister={props.onRegister}
                onLogin={props.onLogin}
                onLoginWithProfile={props.onLoginWithProfile}
                onDeleteAuthProfile={props.onDeleteAuthProfile}
                onLogout={props.onLogout}
                onSyncNow={props.onSyncNow}
              />
            )}

            {section === 'sync' && (
              <div className="settings-card">
                <MirrorSettingsTab
                  settings={props.settings}
                  onSetMirrorConfig={props.onSetMirrorConfig}
                  onPickMirrorDir={props.onPickMirrorDir}
                  onMirrorAll={props.onMirrorAll}
                  onCleanupOrphanBlobs={props.onCleanupOrphanBlobs}
                />
              </div>
            )}

            {section === 'browser' && <BrowserSettingsSection />}
            {section === 'video' && <VideoSettingsSection state={videoState} />}
            {section === 'ai' && <AiProvidersSettingsSection state={videoState} />}
            {section === 'toolchain' && <ToolchainSettingsSection state={videoState} />}
          </div>
        </section>
      </div>
    </Dialog>
  );
}
