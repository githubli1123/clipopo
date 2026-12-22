import type { EffectiveSyncPolicy } from '@clipopo/shared';
import { Film, FolderSync, Globe, Sparkles, User, Wrench, X } from 'lucide-react';
import { useState, type JSX } from 'react';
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
import { AccountSettingsSection } from './AccountSettingsSection.js';
import { AiProvidersSettingsSection } from './AiProvidersSettingsSection.js';
import { BrowserSettingsSection } from './BrowserSettingsSection.js';
import { ToolchainSettingsSection } from './ToolchainSettingsSection.js';
import { VideoSettingsSection } from './VideoSettingsSection.js';

export type SettingsSectionId = 'account' | 'sync' | 'browser' | 'video' | 'ai' | 'toolchain';

interface NavItemMeta {
  readonly id: SettingsSectionId;
  readonly label: string;
  readonly description: string;
  readonly icon: JSX.Element;
}

const NAV_ITEMS: readonly NavItemMeta[] = [
  {
    id: 'account',
    label: '账号与云端',
    description: '登录、多设备账号记忆与云端服务地址',
    icon: <User size={15} />,
  },
  {
    id: 'sync',
    label: '同步与镜像',
    description: '全局默认同步策略、Obsidian 单向导出与本地缓存清理',
    icon: <FolderSync size={15} />,
  },
  {
    id: 'browser',
    label: '内置浏览器与站点 Cookie',
    description: '管理登录态、人机验证凭证与访客 Cookie（图文与视频剪藏共享）',
    icon: <Globe size={15} />,
  },
  {
    id: 'video',
    label: '视频与采集',
    description: '三档意图预设、防爆安全阀与网络代理',
    icon: <Film size={15} />,
  },
  {
    id: 'ai',
    label: 'AI 与转写',
    description: 'BYOK OpenAI 兼容 LLM 与 Whisper 语音转写（系统密钥加密）',
    icon: <Sparkles size={15} />,
  },
  {
    id: 'toolchain',
    label: '工具链',
    description: 'ffmpeg、ffprobe、yt-dlp 与 JS 运行时状态检测和路径覆盖',
    icon: <Wrench size={15} />,
  },
];

export interface SettingsPageProps {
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
  readonly onSetDefaultPolicy: (policy: EffectiveSyncPolicy) => Promise<void>;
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
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings-shell" onClick={(e) => e.stopPropagation()}>
        <aside className="settings-nav">
          <div className="settings-nav-header">
            <span className="settings-nav-title">设置</span>
            {settings?.instanceName && (
              <span className="instance-badge">{settings.instanceName}</span>
            )}
          </div>
          <nav className="settings-nav-list">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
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
            <button type="button" className="icon-btn" onClick={onClose} title="关闭设置">
              <X size={16} />
            </button>
          </header>

          <div className="settings-content-body">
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
                  onSetDefaultPolicy={props.onSetDefaultPolicy}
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
    </div>
  );
}
