import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ClipStartInput,
  DesktopAuthState,
  DesktopDocDto,
  DesktopDocSummaryDto,
  DesktopSettingsDto,
  DocsCreateNoteInput,
  SavedAuthProfileDto,
  SettingsSetMirrorConfigInput,
  SyncStatusDto,
} from '../../../shared/ipc.js';
import { acceptCurrentDocument, documentActions, useCloudReadOnly } from './useCloudDocuments.js';
import { createAuthActionHandlers } from './clipopoAuthActions.js';
import {
  executeCleanupOrphanBlobs,
  executeDeleteAuthProfile,
  executeLogout,
  executeMirrorAll,
  executePickMirrorDir,
  executeRefreshDocList,
  executeRefreshWorkspace,
  executeSetMirrorConfig,
  formatSyncSummaryToast,
  preserveIfUnchanged,
  requireBridge,
  runDocEnvelopeAction,
  runEnvelopeBoolAction,
  runGuarded,
  type ClipopoAppState,
  type DocFilterKind,
} from './clipopoAppActions.js';

export type { ClipopoAppState, DocFilterKind };

export function useClipopoApp(editMode: boolean): ClipopoAppState {
  const [docs, setDocs] = useState<DesktopDocSummaryDto[]>([]);
  const [activeId, changeActiveId] = useState<string | null>(null);
  const [activeDoc, setActiveDoc] = useState<DesktopDocDto | null>(null);
  const [filterKind, setFilterKind] = useState<DocFilterKind>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [authState, setAuthState] = useState<DesktopAuthState | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusDto | null>(null);
  const [settings, setSettings] = useState<DesktopSettingsDto | null>(null);
  const [authProfiles, setAuthProfiles] = useState<SavedAuthProfileDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [clipping, setClipping] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const workspace = useRef(0);
  const activeIdRef = useRef<string | null>(null);
  const searchQueryRef = useRef('');
  const searchMountedRef = useRef(false);

  const editing = useRef(editMode);
  editing.current = editMode;
  const setActiveId = useCallback((id: string | null) => {
    activeIdRef.current = id;
    changeActiveId(id);
  }, []);
  const acceptDocument = useCallback((doc: DesktopDocDto) => {
    if (doc.id === activeIdRef.current) setActiveDoc((prev) => acceptCurrentDocument(prev, doc));
  }, []);
  useEffect(() => {
    searchQueryRef.current = searchQuery;
  }, [searchQuery]);

  const showToast = useCallback((msg: string) => setToastMessage(msg), []);
  const dismissToast = useCallback(() => setToastMessage(null), []);

  const refreshAll = useCallback(() => {
    const generation = workspace.current;
    const selected = activeIdRef.current;
    return executeRefreshWorkspace({
      bridge: requireBridge(),
      query: searchQueryRef.current,
      activeId: selected,
      isCurrent: () => generation === workspace.current,
      setDocs: (next) => setDocs((prev) => preserveIfUnchanged(prev, next)),
      setActiveId: (next) => {
        if (selected === activeIdRef.current && !(selected && editing.current)) setActiveId(next);
      },
      setActiveDoc: (next) => {
        if (next) acceptDocument(next);
        else if (!activeIdRef.current) setActiveDoc(null);
      },
      setAuthState: (next) => setAuthState((prev) => preserveIfUnchanged(prev, next)),
      setSyncStatus: (next) => setSyncStatus((prev) => preserveIfUnchanged(prev, next)),
      setSettings: (next) => setSettings((prev) => preserveIfUnchanged(prev, next)),
      setAuthProfiles: (next) => setAuthProfiles((prev) => preserveIfUnchanged(prev, next)),
    });
  }, [acceptDocument, setActiveId]);

  const refreshDocList = useCallback(() => {
    const generation = workspace.current;
    return executeRefreshDocList({
      bridge: requireBridge(),
      query: searchQueryRef.current,
      setDocs: (next) => {
        if (generation === workspace.current) setDocs((prev) => preserveIfUnchanged(prev, next));
      },
    });
  }, []);

  const reloadAccount = useCallback(() => {
    workspace.current += 1;
    setDocs([]);
    setActiveId(null);
    setActiveDoc(null);
    setSyncStatus(null);
    setSearchQuery('');
    searchQueryRef.current = '';
    return refreshAll();
  }, [refreshAll, setActiveId]);

  const { register, login, loginWithProfile } = useMemo(
    () => createAuthActionHandlers({ setAuthState, refreshAll: reloadAccount, showToast }),
    [reloadAccount, showToast],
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
        if (!cancelled && res.ok && res.value) {
          acceptDocument(res.value);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeId, acceptDocument]);

  useEffect(() => {
    if (!searchMountedRef.current) {
      searchMountedRef.current = true;
      return undefined;
    }
    let cancelled = false;
    const generation = workspace.current;
    const timer = window.setTimeout(() => {
      const q = searchQuery.trim();
      void requireBridge()
        .listDocs(q ? { query: q } : undefined)
        .then((res) => {
          if (!cancelled && generation === workspace.current && res.ok) setDocs(res.value);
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
    document.title = settings?.instanceName ? `Clipopo [${settings.instanceName}]` : 'Clipopo';
  }, [settings?.instanceName]);

  useEffect(() => {
    if (!toastMessage) return undefined;
    const timer = window.setTimeout(() => setToastMessage(null), 3_000);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  const clipUrl = useCallback(
    async (input: ClipStartInput): Promise<boolean> => {
      setClipping(true);
      try {
        return await runDocEnvelopeAction({
          action: () => requireBridge().clipUrl(input),
          setActiveDoc,
          setActiveId,
          refreshAll,
          showToast,
          formatMessage: (doc) => `剪藏完成：「${doc.title}」`,
        });
      } finally {
        setClipping(false);
      }
    },
    [refreshAll, showToast, setActiveId],
  );

  const createNote = useCallback(
    (input: DocsCreateNoteInput): Promise<boolean> =>
      runDocEnvelopeAction({
        action: () => requireBridge().createNote(input),
        setActiveDoc,
        setActiveId,
        refreshAll,
        showToast,
        formatMessage: (doc) => `已创建笔记「${doc.title}」`,
      }),
    [refreshAll, showToast, setActiveId],
  );

  const readOnly = useCloudReadOnly(authState?.authenticated === true, syncStatus);
  const writes = documentActions({
    activeDoc,
    showToast,
    refreshDocList,
    setActiveId,
    acceptDocument,
  });

  const deleteDoc = useCallback(
    (id: string): Promise<boolean> =>
      runEnvelopeBoolAction(
        () => requireBridge().deleteDoc(id),
        async () => {
          await refreshAll();
          showToast('已移入回收站，30 天内可恢复');
        },
        showToast,
      ),
    [refreshAll, showToast],
  );

  const deleteAuthProfile = useCallback(
    (profileId: string) =>
      executeDeleteAuthProfile({ bridge: requireBridge(), profileId, refreshAll, showToast }),
    [refreshAll, showToast],
  );

  const logout = useCallback(
    () => executeLogout({ bridge: requireBridge(), refreshAll: reloadAccount, showToast }),
    [reloadAccount, showToast],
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
        false,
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
    () => executeCleanupOrphanBlobs({ bridge: requireBridge(), showToast }),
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
    authProfiles,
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
    readOnly,
    ...writes,
    deleteDoc,
    register,
    login,
    loginWithProfile,
    deleteAuthProfile,
    logout,
    syncNow,
    setMirrorConfig,
    pickMirrorDir,
    mirrorAll,
    cleanupOrphanBlobs,
  };
}
