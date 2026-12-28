import type { ResultEnvelope } from '@clipopo/shared';
import { describe, expect, it, vi } from 'vitest';
import type { ClipopoDesktopBridge, DesktopSettingsDto } from '../../../shared/ipc.js';
import {
  executeCleanupOrphanBlobs,
  executeDeleteAuthProfile,
  executeLogout,
  executeSetDefaultSyncPolicy,
  executeSetMirrorConfig,
  formatSyncSummaryToast,
  preserveIfUnchanged,
  runGuarded,
} from './clipopoAppActions.js';

function okEnv<T>(value: T): ResultEnvelope<T> {
  return { ok: true, traceId: 't1', value };
}

function errEnv(message: string): ResultEnvelope<never> {
  return { ok: false, traceId: 't1', error: { code: 'INTERNAL_ERROR', message, retryable: false } };
}

describe('clipopoAppActions', () => {
  it('reports mirror configuration failures to the navigation guard', async () => {
    const bridge = {
      setMirrorConfig: vi.fn(() => Promise.resolve(errEnv('目录不可写'))),
    } as unknown as ClipopoDesktopBridge;
    const setSettings = vi.fn();
    const showToast = vi.fn();
    const saved = await executeSetMirrorConfig({
      bridge,
      setSettings,
      showToast,
      input: { enabled: true, targetDir: '/notes' },
    });
    expect(saved).toBe(false);
    expect(setSettings).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('目录不可写');
  });

  it('executeSetDefaultSyncPolicy refreshes docs and sync counts after updating default policy', async () => {
    const nextSettings: DesktopSettingsDto = {
      defaultSyncPolicy: 'local_only',
      mirrorEnabled: false,
      mirrorTargetDir: '',
      serverUrl: 'http://127.0.0.1:8787',
      instanceName: null,
    };
    const setSettings = vi.fn();
    const refreshAll = vi.fn(() => Promise.resolve());
    const showToast = vi.fn();
    const bridge = {
      setDefaultSyncPolicy: vi.fn(() => Promise.resolve(okEnv(nextSettings))),
    } as unknown as ClipopoDesktopBridge;

    await executeSetDefaultSyncPolicy({
      bridge,
      policy: 'local_only',
      setSettings,
      refreshAll,
      showToast,
    });

    expect(setSettings).toHaveBeenCalledWith(nextSettings);
    expect(refreshAll).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('默认同步策略已更新为 local_only');
  });

  it('executeSetDefaultSyncPolicy skips refresh and surfaces error on failed envelope or rejection', async () => {
    const setSettings = vi.fn();
    const refreshAll = vi.fn(() => Promise.resolve());
    const showToast = vi.fn();

    const failBridge = {
      setDefaultSyncPolicy: vi.fn(() => Promise.resolve(errEnv('policy failed'))),
    } as unknown as ClipopoDesktopBridge;

    await executeSetDefaultSyncPolicy({
      bridge: failBridge,
      policy: 'cloud_sync',
      setSettings,
      refreshAll,
      showToast,
    });
    expect(refreshAll).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('policy failed');

    const rejectBridge = {
      setDefaultSyncPolicy: vi.fn(() => Promise.reject(new Error('ipc timeout'))),
    } as unknown as ClipopoDesktopBridge;

    await executeSetDefaultSyncPolicy({
      bridge: rejectBridge,
      policy: 'cloud_sync',
      setSettings,
      refreshAll,
      showToast,
    });
    expect(showToast).toHaveBeenCalledWith('ipc timeout');
  });

  it('executeLogout checks envelope ok and only refreshes when logout succeeds', async () => {
    const refreshAll = vi.fn(() => Promise.resolve());
    const showToast = vi.fn();

    const failBridge = {
      logout: vi.fn(() => Promise.resolve(errEnv('logout failed'))),
    } as unknown as ClipopoDesktopBridge;
    await executeLogout({ bridge: failBridge, refreshAll, showToast });
    expect(refreshAll).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('logout failed');

    const okBridge = {
      logout: vi.fn(() => Promise.resolve(okEnv({ accepted: true as const }))),
    } as unknown as ClipopoDesktopBridge;
    await executeLogout({ bridge: okBridge, refreshAll, showToast });
    expect(refreshAll).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('已退出云端账号');
  });

  it('runGuarded returns fallback value when callback rejects', async () => {
    const onError = vi.fn();
    const out = await runGuarded(() => Promise.reject(new Error('bridge dead')), onError, false);
    expect(out).toBe(false);
    expect(onError).toHaveBeenCalledWith('bridge dead');
  });

  it('formatSyncSummaryToast surfaces expired-session prompt when unauthenticated has UNAUTHORIZED code', () => {
    expect(
      formatSyncSummaryToast({
        status: 'unauthenticated',
        synced: 0,
        pulled: 0,
        conflicts: 0,
        revoked: 0,
        errorCode: 'UNAUTHORIZED',
        error: 'Token expired',
      }),
    ).toBe('登录已过期，请重新登录');

    expect(
      formatSyncSummaryToast({
        status: 'unauthenticated',
        synced: 0,
        pulled: 0,
        conflicts: 0,
        revoked: 0,
      }),
    ).toBe('请先登录云端账号再同步');
  });

  it('executeCleanupOrphanBlobs formats freed size or empty message cleanly', async () => {
    const showToast = vi.fn();
    const emptyBridge = {
      cleanupOrphanBlobs: vi.fn(() =>
        Promise.resolve(okEnv({ removedCount: 0, freedBytes: 0, skippedRecentCount: 0 })),
      ),
    } as unknown as ClipopoDesktopBridge;

    await executeCleanupOrphanBlobs({ bridge: emptyBridge, showToast });
    expect(showToast).toHaveBeenCalledWith('没有可清理的未引用本地缓存');

    const freedBridge = {
      cleanupOrphanBlobs: vi.fn(() =>
        Promise.resolve(
          okEnv({ removedCount: 2, freedBytes: 3 * 1024 * 1024, skippedRecentCount: 0 }),
        ),
      ),
    } as unknown as ClipopoDesktopBridge;

    await executeCleanupOrphanBlobs({ bridge: freedBridge, showToast });
    expect(showToast).toHaveBeenCalledWith('已清理 2 个未引用缓存（释放 3.00 MB）');
  });

  it('preserveIfUnchanged keeps previous reference when deeply equal and returns next on change', () => {
    const prev = [{ id: 'doc-1', title: 'Hello', tags: ['a'] }];
    const same = [{ id: 'doc-1', title: 'Hello', tags: ['a'] }];
    const changed = [{ id: 'doc-1', title: 'Updated', tags: ['a'] }];

    expect(preserveIfUnchanged(prev, same)).toBe(prev);
    expect(preserveIfUnchanged(prev, changed)).toBe(changed);
  });

  it('executeDeleteAuthProfile calls bridge and refreshes workspace on ack', async () => {
    const refreshAll = vi.fn(() => Promise.resolve());
    const showToast = vi.fn();
    const deleteAuthProfile = vi.fn(() => Promise.resolve(okEnv({ accepted: true as const })));
    const bridge = { deleteAuthProfile } as unknown as ClipopoDesktopBridge;

    await executeDeleteAuthProfile({ bridge, profileId: 'p1', refreshAll, showToast });
    expect(deleteAuthProfile).toHaveBeenCalledWith('p1');
    expect(refreshAll).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('已删除已保存的登录记忆');
  });
});
