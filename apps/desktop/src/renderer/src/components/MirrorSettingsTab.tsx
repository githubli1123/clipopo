import type { EffectiveSyncPolicy } from '@clipopo/shared';
import { FolderOpen, Trash2 } from 'lucide-react';
import { useState, type JSX } from 'react';
import type { DesktopSettingsDto, SettingsSetMirrorConfigInput } from '../../../shared/ipc.js';
import { useDiagnosticsSettings } from '../hooks/useDiagnostics.js';

interface MirrorSettingsTabProps {
  readonly settings: DesktopSettingsDto | null;
  readonly onSetDefaultPolicy: (policy: EffectiveSyncPolicy) => Promise<void>;
  readonly onSetMirrorConfig: (input: SettingsSetMirrorConfigInput) => Promise<void>;
  readonly onPickMirrorDir: () => Promise<string | null>;
  readonly onMirrorAll: () => Promise<void>;
  readonly onCleanupOrphanBlobs: () => Promise<void>;
}

export function MirrorSettingsTab(props: MirrorSettingsTabProps): JSX.Element {
  const {
    settings,
    onSetDefaultPolicy,
    onSetMirrorConfig,
    onPickMirrorDir,
    onMirrorAll,
    onCleanupOrphanBlobs,
  } = props;

  const [mirrorEnabled, setMirrorEnabled] = useState(settings?.mirrorEnabled ?? false);
  const [mirrorTargetDir, setMirrorTargetDir] = useState(settings?.mirrorTargetDir ?? '');
  const diagnostics = useDiagnosticsSettings();
  const usedMb = ((diagnostics.status?.totalBytes ?? 0) / (1024 * 1024)).toFixed(2);
  const maxMb = ((diagnostics.status?.maxBytes ?? 25 * 1024 * 1024) / (1024 * 1024)).toFixed(0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={{ fontWeight: 600 }}>默认同步策略</span>
        <select
          value={settings?.defaultSyncPolicy ?? 'cloud_sync'}
          onChange={(e) => void onSetDefaultPolicy(e.target.value as EffectiveSyncPolicy)}
          style={{
            padding: '7px 10px',
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--bg)',
          }}
        >
          <option value="cloud_sync">默认云同步 (cloud_sync)</option>
          <option value="local_only">默认仅本地 (local_only)</option>
        </select>
      </label>

      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <input
            type="checkbox"
            checked={mirrorEnabled}
            onChange={(e) => setMirrorEnabled(e.target.checked)}
          />
          <span style={{ fontWeight: 600 }}>开启 Obsidian 单向 MD 镜像（方案 A+）</span>
        </label>

        <div style={{ display: 'flex', gap: 6 }}>
          <input
            type="text"
            value={mirrorTargetDir}
            onChange={(e) => setMirrorTargetDir(e.target.value)}
            placeholder="选择本地导出目录，如 D:\Obsidian\Clipopo"
            style={{
              flex: 1,
              padding: '7px 10px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--bg)',
            }}
          />
          <button
            type="button"
            className="pill-btn"
            onClick={() => {
              void onPickMirrorDir().then((picked) => {
                if (picked) setMirrorTargetDir(picked);
              });
            }}
          >
            <FolderOpen size={13} />
            <span>选择</span>
          </button>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
          <button type="button" className="pill-btn" onClick={() => void onMirrorAll()}>
            立即全量镜像
          </button>
          <button
            type="button"
            className="primary-btn"
            onClick={() =>
              void onSetMirrorConfig({
                enabled: mirrorEnabled,
                targetDir: mirrorTargetDir,
              })
            }
          >
            保存镜像配置
          </button>
        </div>
      </div>

      <div
        style={{
          borderTop: '1px solid var(--border)',
          paddingTop: 12,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div>
          <div style={{ fontWeight: 600 }}>本地媒体缓存清理</div>
          <div style={{ color: 'var(--muted)' }}>
            安全清理所有账号已删除或不再被引用的本地视频/图片缓存
          </div>
        </div>
        <button type="button" className="pill-btn" onClick={() => void onCleanupOrphanBlobs()}>
          立即清理
        </button>
      </div>

      <div
        style={{
          borderTop: '1px solid var(--border)',
          paddingTop: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ fontWeight: 600 }}>剪藏诊断与失败案例上报</div>
        <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <input
            type="checkbox"
            checked={diagnostics.status?.uploadEnabled ?? true}
            disabled={diagnostics.busy || diagnostics.loading}
            onChange={(e) => void diagnostics.setUploadEnabled(e.target.checked)}
            style={{ marginTop: 3 }}
          />
          <span style={{ lineHeight: 1.45 }}>
            自动上报剪藏失败与降级案例（仅已登录且 <code>cloud_sync</code> 任务生效，自动脱敏
            Token/Cookie，绝不上报 <code>local_only</code>、个人笔记与本地视频）
          </span>
        </label>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <span style={{ color: 'var(--muted)', fontSize: 12 }}>
            本地黑匣子占用：{usedMb} MB / {maxMb} MB（共 {diagnostics.status?.traceCount ?? 0}{' '}
            条记录
            {diagnostics.status && diagnostics.status.pendingUploads > 0
              ? `，待上报 ${String(diagnostics.status.pendingUploads)} 条`
              : ''}
            ）
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="pill-btn"
              disabled={diagnostics.busy}
              onClick={() => void diagnostics.openRootDir()}
            >
              <FolderOpen size={13} />
              <span>打开诊断目录</span>
            </button>
            <button
              type="button"
              className="pill-btn"
              disabled={diagnostics.busy}
              onClick={() => void diagnostics.clearAll()}
            >
              <Trash2 size={13} />
              <span>清空记录</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
