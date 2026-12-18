import type {
  DocumentKind,
  EffectiveSyncPolicy,
  ResultEnvelope,
  SyncPolicy,
} from '@clipopo/shared';
import type {
  AuthLoginInput,
  AuthRegisterInput,
  CleanupBlobsResult,
  ClipopoDesktopBridge,
  ClipStartInput,
  DesktopAuthState,
  DesktopDocDto,
  DesktopDocSummaryDto,
  DesktopSettingsDto,
  DocsCreateNoteInput,
  DocsUpdateInput,
  SavedAuthProfileDto,
  SettingsSetMirrorConfigInput,
  SyncRunSummaryDto,
  SyncStatusDto,
} from '../../../shared/ipc.js';

export type DocFilterKind = 'all' | DocumentKind;

export function requireBridge(): ClipopoDesktopBridge {
  if (!window.clipopoBridge) {
    throw new Error('Desktop preload bridge unavailable');
  }
  return window.clipopoBridge;
}

export function preserveIfUnchanged<T>(prev: T, next: T): T {
  if (Object.is(prev, next)) {
    return prev;
  }
  if (JSON.stringify(prev) === JSON.stringify(next)) {
    return prev;
  }
  return next;
}

export interface ClipopoAppState {
  readonly docs: DesktopDocSummaryDto[];
  readonly activeDoc: DesktopDocDto | null;
  readonly filterKind: DocFilterKind;
  readonly searchQuery: string;
  readonly authState: DesktopAuthState | null;
  readonly syncStatus: SyncStatusDto | null;
  readonly settings: DesktopSettingsDto | null;
  readonly authProfiles: SavedAuthProfileDto[];
  readonly loading: boolean;
  readonly clipping: boolean;
  readonly syncing: boolean;
  readonly toastMessage: string | null;
  setActiveId: (id: string | null) => void;
  setFilterKind: (kind: DocFilterKind) => void;
  setSearchQuery: (query: string) => void;
  showToast: (msg: string) => void;
  dismissToast: () => void;
  refreshAll: () => Promise<void>;
  clipUrl: (input: ClipStartInput) => Promise<boolean>;
  createNote: (input: DocsCreateNoteInput) => Promise<boolean>;
  updateDoc: (input: DocsUpdateInput, options?: { readonly silent?: boolean }) => Promise<boolean>;
  setDocSyncPolicy: (id: string, syncPolicy: SyncPolicy) => Promise<boolean>;
  deleteDoc: (id: string) => Promise<boolean>;
  register: (input: AuthRegisterInput) => Promise<boolean>;
  login: (input: AuthLoginInput) => Promise<boolean>;
  loginWithProfile: (profileId: string) => Promise<boolean>;
  deleteAuthProfile: (profileId: string) => Promise<void>;
  logout: () => Promise<void>;
  syncNow: () => Promise<void>;
  setDefaultSyncPolicy: (policy: EffectiveSyncPolicy) => Promise<void>;
  setMirrorConfig: (input: SettingsSetMirrorConfigInput) => Promise<void>;
  pickMirrorDir: () => Promise<string | null>;
  mirrorAll: () => Promise<void>;
  cleanupOrphanBlobs: () => Promise<void>;
}

export function toErrorMessage(error: unknown, fallback = '操作失败'): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return fallback;
}

export async function runGuarded<T>(
  fn: () => Promise<T>,
  onError: (message: string) => void,
  fallback: T,
): Promise<T> {
  try {
    return await fn();
  } catch (error: unknown) {
    onError(toErrorMessage(error));
    return fallback;
  }
}

export function runEnvelopeBoolAction<T>(
  action: () => Promise<ResultEnvelope<T>>,
  onSuccess: (value: T) => Promise<void> | void,
  showToast: (message: string) => void,
): Promise<boolean> {
  return runGuarded(
    async () => {
      const res = await action();
      if (!res.ok) {
        showToast(res.error.message);
        return false;
      }
      await onSuccess(res.value);
      return true;
    },
    showToast,
    false,
  );
}

export async function executeSetDefaultSyncPolicy(deps: {
  readonly bridge: ClipopoDesktopBridge;
  readonly policy: EffectiveSyncPolicy;
  readonly setSettings: (settings: DesktopSettingsDto) => void;
  readonly refreshAll: () => Promise<void>;
  readonly showToast: (message: string) => void;
}): Promise<void> {
  await runGuarded(
    async () => {
      const res = await deps.bridge.setDefaultSyncPolicy(deps.policy);
      if (!res.ok) {
        deps.showToast(res.error.message);
        return;
      }
      deps.setSettings(res.value);
      await deps.refreshAll();
      deps.showToast(`默认同步策略已更新为 ${deps.policy}`);
    },
    deps.showToast,
    undefined,
  );
}

export async function executeLogout(deps: {
  readonly bridge: ClipopoDesktopBridge;
  readonly refreshAll: () => Promise<void>;
  readonly showToast: (message: string) => void;
}): Promise<void> {
  await runGuarded(
    async () => {
      const res = await deps.bridge.logout();
      if (!res.ok) {
        deps.showToast(res.error.message);
        return;
      }
      await deps.refreshAll();
      deps.showToast('已退出云端账号');
    },
    deps.showToast,
    undefined,
  );
}

export function formatSyncSummaryToast(summary: SyncRunSummaryDto): string {
  if (summary.status === 'unauthenticated') {
    if (summary.errorCode === 'UNAUTHORIZED') {
      return '登录已过期，请重新登录';
    }
    return '请先登录云端账号再同步';
  }
  if (summary.status === 'error') {
    return `同步失败：${summary.error ?? '未知错误'}`;
  }
  const rejectedNote = (summary.rejected ?? 0) > 0 ? `，跳过 ${summary.rejected}` : '';
  return `同步完成：上传 ${summary.synced}，拉取 ${summary.pulled}，冲突 ${summary.conflicts}${rejectedNote}`;
}

export function formatCleanupBlobsToast(result: CleanupBlobsResult): string {
  if (result.removedCount === 0) {
    return '没有可清理的未引用本地缓存';
  }
  const freedMb = (result.freedBytes / (1024 * 1024)).toFixed(2);
  return `已清理 ${result.removedCount} 个未引用缓存（释放 ${freedMb} MB）`;
}

export async function executeCleanupOrphanBlobs(deps: {
  readonly bridge: ClipopoDesktopBridge;
  readonly showToast: (message: string) => void;
}): Promise<void> {
  await runGuarded(
    async () => {
      const res = await deps.bridge.cleanupOrphanBlobs();
      deps.showToast(res.ok ? formatCleanupBlobsToast(res.value) : res.error.message);
    },
    deps.showToast,
    undefined,
  );
}

export async function executeSetMirrorConfig(deps: {
  readonly bridge: ClipopoDesktopBridge;
  readonly input: SettingsSetMirrorConfigInput;
  readonly setSettings: (settings: DesktopSettingsDto) => void;
  readonly showToast: (message: string) => void;
}): Promise<void> {
  const res = await deps.bridge.setMirrorConfig(deps.input);
  if (res.ok) {
    deps.setSettings(res.value);
    deps.showToast('Obsidian 单向镜像配置已保存');
  } else {
    deps.showToast(res.error.message);
  }
}

export async function executePickMirrorDir(bridge: ClipopoDesktopBridge): Promise<string | null> {
  const res = await bridge.pickMirrorDir();
  return res.ok && !res.value.canceled ? res.value.path : null;
}

export function runDocEnvelopeAction(deps: {
  readonly action: () => Promise<ResultEnvelope<DesktopDocDto>>;
  readonly setActiveDoc: (doc: DesktopDocDto) => void;
  readonly setActiveId?: (id: string) => void;
  readonly refreshAll: () => Promise<void>;
  readonly showToast: (message: string) => void;
  readonly formatMessage: (doc: DesktopDocDto) => string;
  readonly silent?: boolean;
  /** 静默保存（自动保存）时的轻量刷新：仅拉取列表，不再并发 6 路 IPC。 */
  readonly refreshDocList?: () => Promise<void>;
}): Promise<boolean> {
  return runEnvelopeBoolAction(
    deps.action,
    async (doc) => {
      deps.setActiveDoc(doc);
      deps.setActiveId?.(doc.id);
      if (deps.silent && deps.refreshDocList) {
        await deps.refreshDocList();
      } else {
        await deps.refreshAll();
      }
      if (!deps.silent) {
        deps.showToast(deps.formatMessage(doc));
      }
    },
    deps.showToast,
  );
}

export function runAuthEnvelopeAction(deps: {
  readonly action: () => Promise<ResultEnvelope<DesktopAuthState>>;
  readonly setAuthState: (state: DesktopAuthState) => void;
  readonly refreshAll: () => Promise<void>;
  readonly showToast: (message: string) => void;
  readonly successPrefix: string;
}): Promise<boolean> {
  return runEnvelopeBoolAction(
    deps.action,
    async (state) => {
      deps.setAuthState(state);
      await deps.refreshAll();
      deps.showToast(`${deps.successPrefix}${state.user?.email ?? ''}`);
    },
    deps.showToast,
  );
}

export async function executeDeleteAuthProfile(deps: {
  readonly bridge: ClipopoDesktopBridge;
  readonly profileId: string;
  readonly refreshAll: () => Promise<void>;
  readonly showToast: (message: string) => void;
}): Promise<void> {
  await runGuarded(
    async () => {
      const res = await deps.bridge.deleteAuthProfile(deps.profileId);
      if (!res.ok) {
        deps.showToast(res.error.message);
        return;
      }
      await deps.refreshAll();
      deps.showToast('已删除已保存的登录记忆');
    },
    deps.showToast,
    undefined,
  );
}

export async function executeRefreshWorkspace(deps: {
  readonly bridge: ClipopoDesktopBridge;
  readonly query: string;
  readonly activeId: string | null;
  readonly setDocs: (docs: DesktopDocSummaryDto[]) => void;
  readonly setActiveId: (id: string | null) => void;
  readonly setActiveDoc: (doc: DesktopDocDto | null) => void;
  readonly setAuthState: (state: DesktopAuthState) => void;
  readonly setSyncStatus: (status: SyncStatusDto) => void;
  readonly setSettings: (settings: DesktopSettingsDto) => void;
  readonly setAuthProfiles: (profiles: SavedAuthProfileDto[]) => void;
}): Promise<void> {
  const q = deps.query.trim();
  const [docsEnv, authEnv, syncEnv, settingsEnv, profilesEnv] = await Promise.all([
    deps.bridge.listDocs(q ? { query: q } : undefined),
    deps.bridge.getAuthState(),
    deps.bridge.getSyncStatus(),
    deps.bridge.getSettings(),
    deps.bridge.listAuthProfiles(),
  ]);
  if (docsEnv.ok) {
    deps.setDocs(docsEnv.value);
    const prevId = deps.activeId;
    const nextId =
      prevId && docsEnv.value.some((d) => d.id === prevId)
        ? prevId
        : (docsEnv.value[0]?.id ?? null);
    deps.setActiveId(nextId);
    if (nextId === prevId && nextId !== null) {
      const docEnv = await deps.bridge.getDoc(nextId);
      if (docEnv.ok) deps.setActiveDoc(docEnv.value);
    } else if (nextId === null) {
      deps.setActiveDoc(null);
    }
  }
  if (authEnv.ok) deps.setAuthState(authEnv.value);
  if (syncEnv.ok) deps.setSyncStatus(syncEnv.value);
  if (settingsEnv.ok) deps.setSettings(settingsEnv.value);
  if (profilesEnv.ok) deps.setAuthProfiles(profilesEnv.value);
}

export async function executeMirrorAll(deps: {
  readonly bridge: ClipopoDesktopBridge;
  readonly showToast: (message: string) => void;
}): Promise<void> {
  const res = await deps.bridge.mirrorAll();
  deps.showToast(res.ok ? `已全量镜像 ${res.value.mirrored} 篇文档` : res.error.message);
}

/** 静默自动保存后的轻量刷新：仅重拉文档列表（单路 IPC）。 */
export async function executeRefreshDocList(deps: {
  readonly bridge: ClipopoDesktopBridge;
  readonly query: string;
  readonly setDocs: (docs: DesktopDocSummaryDto[]) => void;
}): Promise<void> {
  const q = deps.query.trim();
  const res = await deps.bridge.listDocs(q ? { query: q } : undefined);
  if (res.ok) {
    deps.setDocs(res.value);
  }
}
