export const WORKSPACE_LAYOUT_KEY = 'clipopo.workspaceLayout.v1';
export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 320;
export const SIDEBAR_DEFAULT = 240;
export const INSPECTOR_MIN = 240;
export const INSPECTOR_MAX = 360;
export const INSPECTOR_DEFAULT = 280;
export const MIN_CANVAS_WIDTH = 560;

export interface WorkspaceLayoutPrefs {
  readonly sidebarWidth: number;
  readonly inspectorWidth: number;
  readonly sidebarCollapsed: boolean;
  readonly inspectorOpen: boolean;
}

export const defaultWorkspaceLayout: WorkspaceLayoutPrefs = {
  sidebarWidth: SIDEBAR_DEFAULT,
  inspectorWidth: INSPECTOR_DEFAULT,
  sidebarCollapsed: false,
  inspectorOpen: false,
};

export interface ResponsiveLayoutState {
  readonly sidebarVisible: boolean;
  readonly sidebarOverlay: boolean;
  readonly sidebarAutoCollapsed: boolean;
  readonly inspectorVisible: boolean;
  readonly inspectorOverlay: boolean;
}

export function clampSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return SIDEBAR_DEFAULT;
  return Math.round(Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, value)));
}

export function clampInspectorWidth(value: number): number {
  if (!Number.isFinite(value)) return INSPECTOR_DEFAULT;
  return Math.round(Math.max(INSPECTOR_MIN, Math.min(INSPECTOR_MAX, value)));
}

export function parseWorkspaceLayout(raw: unknown): WorkspaceLayoutPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaultWorkspaceLayout;
  const record = raw as Record<string, unknown>;
  return {
    sidebarWidth:
      typeof record.sidebarWidth === 'number'
        ? clampSidebarWidth(record.sidebarWidth)
        : defaultWorkspaceLayout.sidebarWidth,
    inspectorWidth:
      typeof record.inspectorWidth === 'number'
        ? clampInspectorWidth(record.inspectorWidth)
        : defaultWorkspaceLayout.inspectorWidth,
    sidebarCollapsed: record.sidebarCollapsed === true,
    inspectorOpen: record.inspectorOpen === true,
  };
}

export function loadWorkspaceLayout(): WorkspaceLayoutPrefs {
  try {
    const raw = window.localStorage.getItem(WORKSPACE_LAYOUT_KEY);
    return raw ? parseWorkspaceLayout(JSON.parse(raw)) : defaultWorkspaceLayout;
  } catch {
    return defaultWorkspaceLayout;
  }
}

export function saveWorkspaceLayout(prefs: WorkspaceLayoutPrefs): void {
  try {
    window.localStorage.setItem(WORKSPACE_LAYOUT_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private mode failures.
  }
}

// Match --space-2 for the outer insets and the draggable gap between panes.
const PANE_GAP = 8;

export function maxDockedInspectorWidth(windowWidth: number, prefs: WorkspaceLayoutPrefs): number {
  const left = prefs.sidebarCollapsed ? PANE_GAP : prefs.sidebarWidth;
  return Math.min(INSPECTOR_MAX, windowWidth - left - 2 * PANE_GAP - MIN_CANVAS_WIDTH);
}

export function computeResponsiveLayout(
  windowWidth: number,
  prefs: WorkspaceLayoutPrefs,
  narrowSidebarOpen: boolean,
): ResponsiveLayoutState {
  const safeWidth = Number.isFinite(windowWidth) && windowWidth > 0 ? windowWidth : 1200;
  const sidebarDockedCandidate = !prefs.sidebarCollapsed;
  const inspectorWanted = prefs.inspectorOpen;

  const inspectorOverlay =
    inspectorWanted && prefs.inspectorWidth > maxDockedInspectorWidth(safeWidth, prefs);
  const sidebarAutoCollapsed =
    sidebarDockedCandidate && safeWidth - prefs.sidebarWidth - PANE_GAP < MIN_CANVAS_WIDTH;

  if (sidebarAutoCollapsed) {
    return {
      sidebarVisible: narrowSidebarOpen,
      sidebarOverlay: narrowSidebarOpen,
      sidebarAutoCollapsed: true,
      inspectorVisible: inspectorWanted,
      inspectorOverlay: inspectorWanted,
    };
  }

  return {
    sidebarVisible: sidebarDockedCandidate,
    sidebarOverlay: false,
    sidebarAutoCollapsed: false,
    inspectorVisible: inspectorWanted,
    inspectorOverlay,
  };
}
