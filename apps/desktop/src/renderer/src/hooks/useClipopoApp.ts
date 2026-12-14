import type { EffectiveSyncPolicy, SyncPolicy } from '@clipopo/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AuthLoginInput,
  AuthRegisterInput,
  ClipStartInput,
  DesktopAuthState,
  DesktopDocDto,
  DesktopDocSummaryDto,
  DesktopSettingsDto,
  DocsCreateNoteInput,
  DocsUpdateInput,
  SettingsSetMirrorConfigInput,
  SyncStatusDto,
} from '../../../shared/ipc.js';
import {
  executeCleanupOrphanBlobs,
  executeLogout,
  executeMirrorAll,
  executePickMirrorDir,
  executeRefreshWorkspace,
  executeSetDefaultSyncPolicy,
  executeSetMirrorConfig,
  formatSyncSummaryToast,
  preserveIfUnchanged,
  requireBridge,
  runEnvelopeBoolAction,
  runGuarded,
  type ClipopoAppState,
  type DocFilterKind,
} from './clipopoAppActions.js';

export type { ClipopoAppState, DocFilterKind };

export function useClipopoApp(): ClipopoAppState {
  const [docs, setDocs] = useState<DesktopDocSummaryDto[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeDoc, setActiveDoc] = useState<DesktopDocDto | null>(null);
  const [filterKind, setFilterKind] = useState<DocFilterKind>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [authState, setAuthState] = useState<DesktopAuthState | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusDto | null>(null);
  const [settings, setSettings] = useState<DesktopSettingsDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [clipping, setClipping] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const activeIdRef = useRef<string | null>(null);
  const searchQueryRef = useRef('');
  const searchMountedRef = useRef(false);

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  useEffect(() => {
    searchQueryRef.current = searchQuery;
  }, [searchQuery]);

  const showToast = useCallback((msg: string) => setToastMessage(msg), []);
  const dismissToast = useCallback(() => setToastMessage(null), []);

  const refreshAll = useCallback(
    () =>
      executeRefreshWorkspace({
        bridge: requireBridge(),
        query: searchQueryRef.current,
        activeId: activeIdRef.current,
        setDocs: (next) => setDocs((prev) => preserveIfUnchanged(prev, next)),
        setActiveId,
        setActiveDoc: (next) => setActiveDoc((prev) => preserveIfUnchanged(prev, next)),
        setAuthState: (next) => setAuthState((prev) => preserveIfUnchanged(prev, next)),
        setSyncStatus: (next) => setSyncStatus((prev) => preserveIfUnchanged(prev, next)),
        setSettings: (next) => setSettings((prev) => preserveIfUnchanged(prev, next)),
      }),
    [],
  );

  useEffect(() => {
    void refreshAll()
      .catch((error: unknown) => {
        setToastMessage(error instanceof Error ? error.message : '初始化加载失败');
      })
      .finally(() => setLoading(false));
  }, [refreshAll]);

  useEffect(() => {
    if (!activeId) {
      setActiveDoc(null);
      return undefined;
    }
    let cancelled = false;
    void requireBridge()
      .getDoc(activeId)
      .then((res) => {
        if (!cancelled && res.ok) {
          setActiveDoc((prev) => preserveIfUnchanged(prev, res.value));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeId]);

  useEffect(() => {
    if (!searchMountedRef.current) {
      searchMountedRef.current = true;
      return undefined;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const q = searchQuery.trim();
      void requireBridge()
        .listDocs(q ? { query: q } : undefined)
        .then((res) => {
          if (!cancelled && res.ok) setDocs(res.value);
        })
        .catch(() => undefined);
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery]);

  useEffect(() => {
    if (!authState?.authenticated) return undefined;
    const timer = window.setInterval(() => {
      void refreshAll().catch(() => undefined);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [authState?.authenticated, refreshAll]);

  useEffect(() => {
    if (!toastMessage) return undefined;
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
            setActiveDoc(doc);
            setActiveId(doc.id);
            await refreshAll();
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
          setActiveDoc(doc);
          setActiveId(doc.id);
          await refreshAll();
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
        async (doc) => {
          setActiveDoc(doc);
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
        async (doc) => {
          setActiveDoc(doc);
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
    (input: SettingsSetMirrorConfigInput) =>
      runGuarded(
        () =>
          executeSetMirrorConfig({
            bridge: requireBridge(),
            input,
            setSettings,
            showToast,
          }),
        showToast,
        undefined,
      ),
    [showToast],
  );

  const pickMirrorDir = useCallback(
    (): Promise<string | null> =>
      runGuarded(() => executePickMirrorDir(requireBridge()), showToast, null),
    [showToast],
  );

  const mirrorAll = useCallback(
    () =>
      runGuarded(
        () => executeMirrorAll({ bridge: requireBridge(), showToast }),
        showToast,
        undefined,
      ),
    [showToast],
  );

  const cleanupOrphanBlobs = useCallback(
    () =>
      runGuarded(
        () => executeCleanupOrphanBlobs({ bridge: requireBridge(), showToast }),
        showToast,
        undefined,
      ),
    [showToast],
  );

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
    cleanupOrphanBlobs,
  };
}
