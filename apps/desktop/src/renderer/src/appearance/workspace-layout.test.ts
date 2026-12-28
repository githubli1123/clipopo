// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clampInspectorWidth,
  clampSidebarWidth,
  computeResponsiveLayout,
  defaultWorkspaceLayout,
  INSPECTOR_MAX,
  INSPECTOR_MIN,
  loadWorkspaceLayout,
  maxDockedInspectorWidth,
  parseWorkspaceLayout,
  saveWorkspaceLayout,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  WORKSPACE_LAYOUT_KEY,
} from './workspace-layout.js';

describe('workspace-layout', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('clamps widths and persists valid preferences', () => {
    expect(clampSidebarWidth(100)).toBe(SIDEBAR_MIN);
    expect(clampSidebarWidth(900)).toBe(SIDEBAR_MAX);
    expect(clampInspectorWidth(120)).toBe(INSPECTOR_MIN);
    expect(clampInspectorWidth(800)).toBe(INSPECTOR_MAX);

    expect(parseWorkspaceLayout(null)).toEqual(defaultWorkspaceLayout);
    saveWorkspaceLayout({
      sidebarWidth: 268,
      inspectorWidth: 300,
      sidebarCollapsed: true,
      inspectorOpen: true,
    });
    expect(loadWorkspaceLayout()).toEqual({
      sidebarWidth: 268,
      inspectorWidth: 300,
      sidebarCollapsed: true,
      inspectorOpen: true,
    });

    window.localStorage.setItem(WORKSPACE_LAYOUT_KEY, '{bad');
    expect(loadWorkspaceLayout()).toEqual(defaultWorkspaceLayout);
  });

  it('reserves both canvas gaps and caps resizing before the inspector becomes an overlay', () => {
    const prefs = { ...defaultWorkspaceLayout, inspectorOpen: true };
    const max = maxDockedInspectorWidth(1100, prefs);
    expect(max).toBe(284);
    expect(
      computeResponsiveLayout(1100, { ...prefs, inspectorWidth: max }, false).inspectorOverlay,
    ).toBe(false);
    expect(
      computeResponsiveLayout(1100, { ...prefs, inspectorWidth: max + 1 }, false).inspectorOverlay,
    ).toBe(true);
    expect(maxDockedInspectorWidth(1600, prefs)).toBe(INSPECTOR_MAX);
    expect(maxDockedInspectorWidth(864, { ...prefs, sidebarCollapsed: true })).toBe(280);
    expect(computeResponsiveLayout(807, prefs, false).sidebarAutoCollapsed).toBe(true);
    expect(computeResponsiveLayout(808, prefs, false).sidebarAutoCollapsed).toBe(false);
  });

  it('overlays inspector first, then auto-collapses sidebar while preserving canvas width', () => {
    const prefs = {
      sidebarWidth: 240,
      inspectorWidth: 280,
      sidebarCollapsed: false,
      inspectorOpen: true,
    };

    // 1200 - 240 - 280 - 16 = 664 >= 560 => both docked
    expect(computeResponsiveLayout(1200, prefs, false)).toEqual({
      sidebarVisible: true,
      sidebarOverlay: false,
      sidebarAutoCollapsed: false,
      inspectorVisible: true,
      inspectorOverlay: false,
    });

    // 900 - 240 - 280 - 16 = 364 < 560, 900 - 240 - 8 = 652 >= 560 => inspector overlays, sidebar stays docked
    expect(computeResponsiveLayout(900, prefs, false)).toEqual({
      sidebarVisible: true,
      sidebarOverlay: false,
      sidebarAutoCollapsed: false,
      inspectorVisible: true,
      inspectorOverlay: true,
    });

    // 720 - 240 - 8 = 472 < 560 => sidebar auto-collapses until user opens overlay drawer
    expect(computeResponsiveLayout(720, prefs, false)).toEqual({
      sidebarVisible: false,
      sidebarOverlay: false,
      sidebarAutoCollapsed: true,
      inspectorVisible: true,
      inspectorOverlay: true,
    });
    expect(computeResponsiveLayout(720, prefs, true)).toEqual({
      sidebarVisible: true,
      sidebarOverlay: true,
      sidebarAutoCollapsed: true,
      inspectorVisible: true,
      inspectorOverlay: true,
    });
  });
});
