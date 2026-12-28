import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  clampInspectorWidth,
  clampSidebarWidth,
  computeResponsiveLayout,
  loadWorkspaceLayout,
  maxDockedInspectorWidth,
  saveWorkspaceLayout,
  type ResponsiveLayoutState,
  type WorkspaceLayoutPrefs,
} from '../appearance/workspace-layout.js';

export interface WorkspaceLayoutController {
  readonly inspectorMax: number;
  readonly compactHeader: boolean;
  readonly prefs: WorkspaceLayoutPrefs;
  readonly layout: ResponsiveLayoutState;
  readonly setSidebarWidth: (width: number) => void;
  readonly setInspectorWidth: (width: number) => void;
  readonly toggleSidebar: () => void;
  readonly expandSidebar: () => void;
  readonly collapseSidebar: () => void;
  readonly closeOverlaySidebar: () => void;
  readonly toggleInspector: () => void;
  readonly setInspectorOpen: (open: boolean) => void;
}

export function useWorkspaceLayout(): WorkspaceLayoutController {
  const [prefs, setPrefs] = useState<WorkspaceLayoutPrefs>(() => loadWorkspaceLayout());
  const [windowWidth, setWindowWidth] = useState<number>(() =>
    typeof window === 'undefined' ? 1200 : window.innerWidth,
  );
  const [narrowSidebarOpen, setNarrowSidebarOpen] = useState(false);

  useEffect(() => {
    function onResize(): void {
      setWindowWidth(window.innerWidth);
    }
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const updatePrefs = useCallback(
    (updater: (prev: WorkspaceLayoutPrefs) => WorkspaceLayoutPrefs) => {
      setPrefs((prev) => {
        const next = updater(prev);
        if (
          next.sidebarWidth === prev.sidebarWidth &&
          next.inspectorWidth === prev.inspectorWidth &&
          next.sidebarCollapsed === prev.sidebarCollapsed &&
          next.inspectorOpen === prev.inspectorOpen
        ) {
          return prev;
        }
        saveWorkspaceLayout(next);
        return next;
      });
    },
    [],
  );

  const layout = useMemo(
    () => computeResponsiveLayout(windowWidth, prefs, narrowSidebarOpen),
    [windowWidth, prefs, narrowSidebarOpen],
  );

  useEffect(() => {
    if (!layout.sidebarAutoCollapsed && narrowSidebarOpen) {
      setNarrowSidebarOpen(false);
    }
  }, [layout.sidebarAutoCollapsed, narrowSidebarOpen]);

  const setSidebarWidth = useCallback(
    (width: number) => {
      updatePrefs((prev) => ({ ...prev, sidebarWidth: clampSidebarWidth(width) }));
    },
    [updatePrefs],
  );

  const setInspectorWidth = useCallback(
    (width: number) => {
      updatePrefs((prev) => ({ ...prev, inspectorWidth: clampInspectorWidth(width) }));
    },
    [updatePrefs],
  );

  const toggleSidebar = useCallback(() => {
    if (layout.sidebarAutoCollapsed) {
      setNarrowSidebarOpen((prev) => !prev);
      return;
    }
    updatePrefs((prev) => ({ ...prev, sidebarCollapsed: !prev.sidebarCollapsed }));
  }, [layout.sidebarAutoCollapsed, updatePrefs]);

  const expandSidebar = useCallback(() => {
    if (layout.sidebarAutoCollapsed) {
      setNarrowSidebarOpen(true);
      return;
    }
    updatePrefs((prev) => ({ ...prev, sidebarCollapsed: false }));
  }, [layout.sidebarAutoCollapsed, updatePrefs]);

  const collapseSidebar = useCallback(() => {
    if (layout.sidebarAutoCollapsed) {
      setNarrowSidebarOpen(false);
      return;
    }
    updatePrefs((prev) => ({ ...prev, sidebarCollapsed: true }));
  }, [layout.sidebarAutoCollapsed, updatePrefs]);

  const closeOverlaySidebar = useCallback(() => {
    setNarrowSidebarOpen(false);
  }, []);

  const toggleInspector = useCallback(() => {
    updatePrefs((prev) => ({ ...prev, inspectorOpen: !prev.inspectorOpen }));
  }, [updatePrefs]);

  const setInspectorOpen = useCallback(
    (open: boolean) => {
      updatePrefs((prev) => ({ ...prev, inspectorOpen: open }));
    },
    [updatePrefs],
  );

  return {
    inspectorMax: maxDockedInspectorWidth(windowWidth, prefs),
    compactHeader: windowWidth < 640,
    prefs,
    layout,
    setSidebarWidth,
    setInspectorWidth,
    toggleSidebar,
    expandSidebar,
    collapseSidebar,
    closeOverlaySidebar,
    toggleInspector,
    setInspectorOpen,
  };
}
