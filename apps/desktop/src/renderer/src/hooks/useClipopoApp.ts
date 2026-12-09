import type { DocumentKind, EffectiveSyncPolicy, SyncPolicy } from '@clipopo/shared';
import { useCallback, useEffect, useState } from 'react';
import type {
  AuthLoginInput,
  AuthRegisterInput,
  ClipopoDesktopBridge,
  ClipStartInput,
  DesktopAuthState,
  DesktopDocDto,
  DesktopSettingsDto,
  DocsCreateNoteInput,
  DocsUpdateInput,
  SettingsSetMirrorConfigInput,
  SyncStatusDto,
} from '../../../shared/ipc.js';

export type DocFilterKind = 'all' | DocumentKind;

function requireBridge(): ClipopoDesktopBridge {
  if (!window.clipopoBridge) {
    throw new Error('Desktop preload bridge unavailable');
  }
  return window.clipopoBridge;
}

export interface ClipopoAppState {
  readonly docs: DesktopDocDto[];
  readonly activeDoc: DesktopDocDto | null;
  readonly filterKind: DocFilterKind;
  readonly searchQuery: string;
  readonly authState: DesktopAuthState | null;
  readonly syncStatus: SyncStatusDto | null;
  readonly settings: DesktopSettingsDto | null;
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
  updateDoc: (input: DocsUpdateInput) => Promise<boolean>;
  setDocSyncPolicy: (id: string, syncPolicy: SyncPolicy) => Promise<boolean>;
  deleteDoc: (id: string) => Promise<boolean>;
  register: (input: AuthRegisterInput) => Promise<boolean>;
  login: (input: AuthLoginInput) => Promise<boolean>;
  logout: () => Promise<void>;
  syncNow: () => Promise<void>;
  setDefaultSyncPolicy: (policy: EffectiveSyncPolicy) => Promise<void>;
  setMirrorConfig: (input: SettingsSetMirrorConfigInput) => Promise<void>;
  pickMirrorDir: () => Promise<string | null>;
  mirrorAll: () => Promise<void>;
}

export function useClipopoApp(): ClipopoAppState {
  const [docs, setDocs] = useState<DesktopDocDto[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [filterKind, setFilterKind] = useState<DocFilterKind>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [authState, setAuthState] = useState<DesktopAuthState | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusDto | null>(null);
  const [settings, setSettings] = useState<DesktopSettingsDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [clipping, setClipping] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  const dismissToast = useCallback(() => {
    setToastMessage(null);
  }, []);

  const refreshAll = useCallback(async () => {
    const bridge = requireBridge();
    const [docsEnv, authEnv, syncEnv, settingsEnv] = await Promise.all([
      bridge.listDocs(),
      bridge.getAuthState(),
      bridge.getSyncStatus(),
      bridge.getSettings(),
    ]);
    if (docsEnv.ok) {
      setDocs(docsEnv.value);
      setActiveId((prev) => {
        if (prev && docsEnv.value.some((d) => d.id === prev)) {
          return prev;
        }
        return docsEnv.value[0]?.id ?? null;
      });
    }
    if (authEnv.ok) setAuthState(authEnv.value);
    if (syncEnv.ok) setSyncStatus(syncEnv.value);
    if (settingsEnv.ok) setSettings(settingsEnv.value);
  }, []);

  useEffect(() => {
    void refreshAll()
      .catch((error: unknown) => {
        setToastMessage(error instanceof Error ? error.message : '初始化加载失败');
      })
      .finally(() => setLoading(false));
  }, [refreshAll]);

  useEffect(() => {
    if (!authState?.authenticated) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      void refreshAll();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [authState?.authenticated, refreshAll]);

  useEffect(() => {
    if (!toastMessage) {
      return undefined;
    }
    const timer = window.setTimeout(() => setToastMessage(null), 3_000);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  const clipUrl = useCallback(
    async (input: ClipStartInput): Promise<boolean> => {
      setClipping(true);
      try {
        const res = await requireBridge().clipUrl(input);
        if (!res.ok) {
          showToast(res.error.message);
          return false;
        }
        await refreshAll();
        setActiveId(res.value.id);
        showToast(`剪藏完成：「${res.value.title}」`);
        return true;
      } finally {
        setClipping(false);
      }
    },
    [refreshAll, showToast],
  );

  const createNote = useCallback(
    async (input: DocsCreateNoteInput): Promise<boolean> => {
      const res = await requireBridge().createNote(input);
      if (!res.ok) {
        showToast(res.error.message);
        return false;
      }
      await refreshAll();
      setActiveId(res.value.id);
      showToast(`已创建笔记「${res.value.title}」`);
      return true;
    },
    [refreshAll, showToast],
  );

  const updateDoc = useCallback(
    async (input: DocsUpdateInput): Promise<boolean> => {
      const res = await requireBridge().updateDoc(input);
      if (!res.ok) {
        showToast(res.error.message);
        return false;
      }
      await refreshAll();
      showToast('已保存更改');
      return true;
    },
    [refreshAll, showToast],
  );

  const setDocSyncPolicy = useCallback(
    async (id: string, syncPolicy: SyncPolicy): Promise<boolean> => {
      const res = await requireBridge().setDocSyncPolicy({ id, syncPolicy });
      if (!res.ok) {
        showToast(res.error.message);
        return false;
      }
      await refreshAll();
      showToast(syncPolicy === 'local_only' ? '已设为仅本地 (local_only)' : '已设为云同步');
      return true;
    },
    [refreshAll, showToast],
  );

  const deleteDoc = useCallback(
    async (id: string): Promise<boolean> => {
      const res = await requireBridge().deleteDoc(id);
      if (!res.ok) {
        showToast(res.error.message);
        return false;
      }
      await refreshAll();
      showToast('已删除条目');
      return true;
    },
    [refreshAll, showToast],
  );

  const register = useCallback(
    async (input: AuthRegisterInput): Promise<boolean> => {
      const res = await requireBridge().register(input);
      if (!res.ok) {
        showToast(res.error.message);
        return false;
      }
      setAuthState(res.value);
      await refreshAll();
      showToast(`已注册并登录：${res.value.user?.email ?? ''}`);
      return true;
    },
    [refreshAll, showToast],
  );

  const login = useCallback(
    async (input: AuthLoginInput): Promise<boolean> => {
      const res = await requireBridge().login(input);
      if (!res.ok) {
        showToast(res.error.message);
        return false;
      }
      setAuthState(res.value);
      await refreshAll();
      showToast(`已登录：${res.value.user?.email ?? ''}`);
      return true;
    },
    [refreshAll, showToast],
  );

  const logout = useCallback(async () => {
    await requireBridge().logout();
    await refreshAll();
    showToast('已退出云端账号');
  }, [refreshAll, showToast]);

  const syncNow = useCallback(async () => {
    setSyncing(true);
    try {
      const res = await requireBridge().syncNow();
      await refreshAll();
      if (!res.ok) {
        showToast(res.error.message);
        return;
      }
      if (res.value.status === 'unauthenticated') {
        showToast('请先登录云端账号再同步');
      } else if (res.value.status === 'error') {
        showToast(`同步失败：${res.value.error ?? '未知错误'}`);
      } else {
        showToast(
          `同步完成：上传 ${res.value.synced}，拉取 ${res.value.pulled}，冲突 ${res.value.conflicts}`,
        );
      }
    } finally {
      setSyncing(false);
    }
  }, [refreshAll, showToast]);

  const setDefaultSyncPolicy = useCallback(
    async (policy: EffectiveSyncPolicy) => {
      const res = await requireBridge().setDefaultSyncPolicy(policy);
      if (res.ok) {
        setSettings(res.value);
        showToast(`默认同步策略已更新为 ${policy}`);
      }
    },
    [showToast],
  );

  const setMirrorConfig = useCallback(
    async (input: SettingsSetMirrorConfigInput) => {
      const res = await requireBridge().setMirrorConfig(input);
      if (res.ok) {
        setSettings(res.value);
        showToast('Obsidian 单向镜像配置已保存');
      }
    },
    [showToast],
  );

  const pickMirrorDir = useCallback(async (): Promise<string | null> => {
    const res = await requireBridge().pickMirrorDir();
    if (res.ok && !res.value.canceled && res.value.path) {
      return res.value.path;
    }
    return null;
  }, []);

  const mirrorAll = useCallback(async () => {
    const res = await requireBridge().mirrorAll();
    if (res.ok) {
      showToast(`已全量镜像 ${res.value.mirrored} 篇文档`);
    } else {
      showToast(res.error.message);
    }
  }, [showToast]);

  const activeDoc = docs.find((d) => d.id === activeId) ?? null;

  return {
    docs,
    activeDoc,
    filterKind,
    searchQuery,
    authState,
    syncStatus,
    settings,
    loading,
    clipping,
    syncing,
    toastMessage,
    setActiveId,
    setFilterKind,
    setSearchQuery,
    showToast,
    dismissToast,
    refreshAll,
    clipUrl,
    createNote,
    updateDoc,
    setDocSyncPolicy,
    deleteDoc,
    register,
    login,
    logout,
    syncNow,
    setDefaultSyncPolicy,
    setMirrorConfig,
    pickMirrorDir,
    mirrorAll,
  };
}
