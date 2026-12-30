import { isDesktopPlatform, type DeviceInfo, type DevicePlatform } from '@clipopo/shared';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowsClockwiseIcon,
  PencilSimpleIcon,
  TrashIcon,
} from '@phosphor-icons/react';
import { useRef, useState } from 'react';
import { useRunnerSettings } from '../../hooks/useRunnerSettings.js';
import { Button, Dialog, IconButton, Input, Switch } from '../ui/index.js';
import styles from './SettingsShared.module.css';

const platforms: Record<DevicePlatform, string> = {
  desktop_mac: 'Mac',
  desktop_win: 'Windows',
  desktop_linux: 'Linux',
  mobile: '移动设备',
  web: '网页',
  extension: '浏览器扩展',
};

export function DeviceSettingsSection({ deviceId }: { deviceId: string }) {
  const { settings, busy, error, refresh } = useRunnerSettings(deviceId);
  const [editing, setEditing] = useState<{ device: DeviceInfo; kind: 'rename' | 'remove' }>();
  const [name, setName] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const computers = settings?.devices.filter((d) => isDesktopPlatform(d.platform)) ?? [];
  const others = settings?.devices.filter((d) => !isDesktopPlatform(d.platform)) ?? [];
  const sleepLabel = '执行剪藏任务期间防系统休眠';

  function restore(target: HTMLButtonElement | null) {
    requestAnimationFrame(() => {
      if (!target?.isConnected) return;
      if (document.activeElement !== document.body && document.activeElement !== target) return;
      const next = target.disabled
        ? target.closest('[role="group"]')?.querySelector<HTMLButtonElement>('button:enabled')
        : target;
      next?.focus({ preventScroll: true });
    });
  }
  async function move(index: number, step: number, button: HTMLButtonElement) {
    const orderedDeviceIds = computers.map((d) => d.id);
    const [moved] = orderedDeviceIds.splice(index, 1);
    if (!moved) return;
    orderedDeviceIds.splice(index + step, 0, moved);
    await refresh({ kind: 'order', orderedDeviceIds });
    restore(button);
  }
  function close() {
    if (!busy) {
      setEditing(undefined);
      restore(trigger.current);
    }
  }
  async function confirm() {
    if (!editing || busy) return;
    const id = editing.device.id;
    const removed = editing.kind === 'remove';
    if (
      await refresh(
        removed
          ? { kind: 'remove', deviceId: id }
          : { kind: 'update', deviceId: id, patch: { name: name.trim() } },
      )
    ) {
      setEditing(undefined);
      restore(removed ? refreshButton.current : trigger.current);
    }
  }
  const notice = error && (
    <div className={styles.notice} data-tone="danger" role="alert">
      {error}
    </div>
  );
  function rows(devices: DeviceInfo[]) {
    return (
      <div className={styles.card}>
        {devices.map((device, index) => {
          const { id, name: label, platform, online, runnerEnabled } = device;
          const current = id === deviceId;
          const desktop = isDesktopPlatform(platform);
          return (
            <div key={id} className={styles.row} role="group" aria-label={label}>
              <div className={styles.rowText}>
                <span className={styles.rowTitle}>
                  {desktop ? '#' + String(index + 1) + '  ' : ''}
                  {label}
                  {current ? '（本机）' : ''}
                </span>
                <span className={styles.rowHint}>
                  {[
                    platforms[platform],
                    online ? '在线' : '离线',
                    desktop ? (runnerEnabled ? '已开启接单' : '已关闭接单') : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
              <div className={styles.inlineRow}>
                {desktop && (
                  <>
                    <IconButton
                      icon={ArrowUpIcon}
                      label={'上移' + label}
                      disabled={busy || index === 0}
                      onClick={(event) => void move(index, -1, event.currentTarget)}
                    />
                    <IconButton
                      icon={ArrowDownIcon}
                      label={'下移' + label}
                      disabled={busy || index === devices.length - 1}
                      onClick={(event) => void move(index, 1, event.currentTarget)}
                    />
                    <Switch
                      label={label + '接单'}
                      checked={!!runnerEnabled}
                      onChange={(enabled) =>
                        void refresh({
                          kind: 'update',
                          deviceId: id,
                          patch: { runnerEnabled: enabled },
                        })
                      }
                    />
                  </>
                )}
                <IconButton
                  icon={PencilSimpleIcon}
                  label={'重命名' + label}
                  disabled={busy}
                  onClick={(event) => {
                    trigger.current = event.currentTarget;
                    setName(label);
                    setEditing({ kind: 'rename', device });
                  }}
                />
                {!current && (
                  <IconButton
                    icon={TrashIcon}
                    label={'移除' + label}
                    disabled={busy}
                    onClick={(event) => {
                      trigger.current = event.currentTarget;
                      setEditing({ kind: 'remove', device });
                    }}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  }
  const rename = editing?.kind === 'rename';
  const title = rename ? '更改设备名称' : '移除设备';
  return (
    <div className={styles.stack}>
      <section className={styles.groupSection}>
        <div className={styles.actionsBetween}>
          <h3 className={styles.groupTitle}>电脑接单顺位</h3>
          <Button
            ref={refreshButton}
            variant="ghost"
            icon={ArrowsClockwiseIcon}
            disabled={busy}
            onClick={() => void refresh()}
          >
            刷新设备
          </Button>
        </div>
        {!editing && notice}
        {!settings && !error && (
          <span role="status" className={styles.loading}>
            正在读取设备…
          </span>
        )}
        {settings && rows(computers)}
      </section>
      {others.length > 0 && (
        <section className={styles.groupSection}>
          <h3 className={styles.groupTitle}>其他设备</h3>
          {rows(others)}
        </section>
      )}
      {settings && (
        <section className={styles.groupSection}>
          <h3 className={styles.groupTitle}>本机设置</h3>
          <div className={styles.card}>
            <div className={styles.row}>
              <div className={styles.rowText}>
                <span className={styles.rowTitle}>{sleepLabel}</span>
                <span className={styles.rowHint}>
                  仅在本机执行网页采集时生效。等待验证时允许休眠，屏幕可以正常关闭。
                </span>
              </div>
              <Switch
                label={sleepLabel}
                checked={settings.preventSleep}
                onChange={(enabled) => void refresh({ kind: 'sleep', enabled })}
              />
            </div>
          </div>
        </section>
      )}
      {editing && (
        <Dialog label={title} onClose={close}>
          <form
            className={styles.stack}
            onSubmit={(event) => {
              event.preventDefault();
              void confirm();
            }}
          >
            <h3 className={styles.groupTitle}>{title}</h3>
            {rename ? (
              <Input
                data-initial-focus
                label="设备名称"
                value={name}
                maxLength={100}
                required
                disabled={busy}
                onChange={(event) => setName(event.target.value)}
              />
            ) : (
              <div className={styles.rowTitle}>
                移除「{editing.device.name}
                」后，这台设备将立即失去云端访问权限，未指定电脑的任务会交给其他设备。指定它执行的任务需要重新提交。
              </div>
            )}
            {notice}
            <div className={styles.actions}>
              <Button data-initial-focus={!rename || undefined} disabled={busy} onClick={close}>
                取消
              </Button>
              <Button
                type="submit"
                busy={busy}
                variant={rename ? 'primary' : 'danger'}
                disabled={rename && (!name.trim() || name.trim() === editing.device.name)}
              >
                {rename ? '保存名称' : '确认移除'}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}
