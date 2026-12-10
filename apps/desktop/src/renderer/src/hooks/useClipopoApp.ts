import type { DocumentKind, EffectiveSyncPolicy, SyncPolicy } from '@clipopo/shared';
import { useCallback, useEffect, useState } from 'react';
import {
  executeLogout,
  executeSetDefaultSyncPolicy,
  formatSyncSummaryToast,
  runEnvelopeBoolAction,
  runGuarded,
} from './clipopoAppActions.js';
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
      void refreshAll().catch(() => undefined);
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
        return await runEnvelopeBoolAction(
          () => requireBridge().clipUrl(input),
          async (doc) => {
            await refreshAll();
            setActiveId(doc.id);
            showToast(`剪藏完成：「${doc.title}」`);
          },
          showToast,
        );
      } finally {
        setClipping(false);
      }
    },
    [refreshAll, showToast],
  );

  const createNote = useCallback(
    (input: DocsCreateNoteInput): Promise<boolean> =>
      runEnvelopeBoolAction(
        () => requireBridge().createNote(input),
        async (doc) => {
          await refreshAll();
          setActiveId(doc.id);
          showToast(`已创建笔记「${doc.title}」`);
        },
        showToast,
      ),
    [refreshAll, showToast],
  );

  const updateDoc = useCallback(
    (input: DocsUpdateInput): Promise<boolean> =>
      runEnvelopeBoolAction(
        () => requireBridge().updateDoc(input),
        async () => {
          await refreshAll();
          showToast('已保存更改');
        },
        showToast,
      ),
    [refreshAll, showToast],
  );

  const setDocSyncPolicy = useCallback(
    (id: string, syncPolicy: SyncPolicy): Promise<boolean> =>
      runEnvelopeBoolAction(
        () => requireBridge().setDocSyncPolicy({ id, syncPolicy }),
        async () => {
          await refreshAll();
          showToast(syncPolicy === 'local_only' ? '已设为仅本地 (local_only)' : '已设为云同步');
        },
        showToast,
      ),
    [refreshAll, showToast],
  );

  const deleteDoc = useCallback(
    (id: string): Promise<boolean> =>
      runEnvelopeBoolAction(
        () => requireBridge().deleteDoc(id),
        async () => {
          await refreshAll();
          showToast('已删除条目');
        },
        showToast,
      ),
    [refreshAll, showToast],
  );

  const register = useCallback(
    (input: AuthRegisterInput): Promise<boolean> =>
      runEnvelopeBoolAction(
        () => requireBridge().register(input),
        async (state) => {
          setAuthState(state);
          await refreshAll();
          showToast(`已注册并登录：${state.user?.email ?? ''}`);
        },
        showToast,
      ),
    [refreshAll, showToast],
  );

  const login = useCallback(
    (input: AuthLoginInput): Promise<boolean> =>
      runEnvelopeBoolAction(
        () => requireBridge().login(input),
        async (state) => {
          setAuthState(state);
          await refreshAll();
          showToast(`已登录：${state.user?.email ?? ''}`);
        },
        showToast,
      ),
    [refreshAll, showToast],
  );

  const logout = useCallback(
    () =>
      runGuarded(
        () => executeLogout({ bridge: requireBridge(), refreshAll, showToast }),
        showToast,
        undefined,
      ),
    [refreshAll, showToast],
  );

  const syncNow = useCallback(async () => {
    setSyncing(true);
    try {
      await runGuarded(
        async () => {
          const res = await requireBridge().syncNow();
          await refreshAll();
          showToast(res.ok ? formatSyncSummaryToast(res.value) : res.error.message);
        },
        showToast,
        undefined,
      );
    } finally {
      setSyncing(false);
    }
  }, [refreshAll, showToast]);

  const setDefaultSyncPolicy = useCallback(
    (policy: EffectiveSyncPolicy) =>
      runGuarded(
        () =>
          executeSetDefaultSyncPolicy({
            bridge: requireBridge(),
            policy,
            setSettings,
            refreshAll,
            showToast,
          }),
        showToast,
        undefined,
      ),
    [refreshAll, showToast],
  );

  const setMirrorConfig = useCallback(
    (input: SettingsSetMirrorConfigInput): Promise<void> =>
      runGuarded(
        async () => {
          const res = await requireBridge().setMirrorConfig(input);
          if (res.ok) {
            setSettings(res.value);
            showToast('Obsidian 单向镜像配置已保存');
          } else {
            showToast(res.error.message);
          }
        },
        showToast,
        undefined,
      ),
    [showToast],
  );

  const pickMirrorDir = useCallback(
    (): Promise<string | null> =>
      runGuarded(
        async () => {
          const res = await requireBridge().pickMirrorDir();
          if (res.ok && !res.value.canceled && res.value.path) {
            return res.value.path;
          }
          return null;
        },
        showToast,
        null,
      ),
    [showToast],
  );

  const mirrorAll = useCallback(
    (): Promise<void> =>
      runGuarded(
        async () => {
          const res = await requireBridge().mirrorAll();
          if (res.ok) {
            showToast(`已全量镜像 ${res.value.mirrored} 篇文档`);
          } else {
            showToast(res.error.message);
          }
        },
        showToast,
        undefined,
      ),
    [showToast],
  );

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
