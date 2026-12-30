import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  DesktopDocDto,
  DesktopDocSummaryDto,
  DesktopSettingsDto,
  DocsCreateNoteInput,
  SettingsSetMirrorConfigInput,
  SyncStatusDto,
} from '../../../shared/ipc.js';
import { acceptCurrentDocument, documentActions, useCloudReadOnly } from './useCloudDocuments.js';
import { useAccountActions, type DesktopSession } from './useDesktopSession.js';
import {
  executeCleanupOrphanBlobs,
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

export function useClipopoApp(editMode: boolean, session: DesktopSession): ClipopoAppState {
  const { authState, checkSession } = session;
  const [docs, setDocs] = useState<DesktopDocSummaryDto[]>([]);
  const [activeId, changeActiveId] = useState<string | null>(null);
  const [activeDoc, setActiveDoc] = useState<DesktopDocDto | null>(null);
  const [filterKind, setFilterKind] = useState<DocFilterKind>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [syncStatus, setSyncStatus] = useState<SyncStatusDto | null>(null);
  const [settings, setSettings] = useState<DesktopSettingsDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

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
    const selected = activeIdRef.current;
    return executeRefreshWorkspace({
      bridge: requireBridge(),
      query: searchQueryRef.current,
      activeId: selected,
      checkSession,
      setDocs: (next) => setDocs((prev) => preserveIfUnchanged(prev, next)),
      setActiveId: (next) => {
        if (selected === activeIdRef.current && !(selected && editing.current)) setActiveId(next);
      },
      setActiveDoc: (next) => {
        if (next) acceptDocument(next);
        else if (!activeIdRef.current) setActiveDoc(null);
      },
      setSyncStatus: (next) => setSyncStatus((prev) => preserveIfUnchanged(prev, next)),
      setSettings: (next) => setSettings((prev) => preserveIfUnchanged(prev, next)),
    });
  }, [acceptDocument, checkSession, setActiveId]);

  const refreshDocList = useCallback(() => {
    return executeRefreshDocList({
      bridge: requireBridge(),
      query: searchQueryRef.current,
      setDocs: (next) => {
        setDocs((prev) => preserveIfUnchanged(prev, next));
      },
    });
  }, []);

  const account = useAccountActions(session, showToast);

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
    const timer = window.setInterval(() => {
      void refreshAll().catch(() => undefined);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [refreshAll]);

  useEffect(() => {
    document.title = settings?.instanceName ? `Clipopo [${settings.instanceName}]` : 'Clipopo';
  }, [settings?.instanceName]);

  useEffect(() => {
    if (!toastMessage) return undefined;
    const timer = window.setTimeout(() => setToastMessage(null), 3_000);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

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
    ...account,
    loading,
    syncing,
    toastMessage,
    setActiveId,
    setFilterKind,
    setSearchQuery,
    showToast,
    dismissToast,
    refreshAll,
    createNote,
    readOnly,
    ...writes,
    deleteDoc,
    syncNow,
    setMirrorConfig,
    pickMirrorDir,
    mirrorAll,
    cleanupOrphanBlobs,
  };
}
