export const fontSizes = [14, 15, 16, 17, 18, 19, 20];
export const lineHeights = [1.5, 1.6, 1.7, 1.75, 1.8, 1.9, 2];

export interface Appearance {
  readonly theme: 'light' | 'dark' | 'system';
  readonly density: 'standard' | 'comfortable' | 'compact';
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly wide: boolean;
  readonly miniToc: boolean;
  readonly hoverPreview: boolean;
  readonly reduceMotion: boolean;
}

export const defaultAppearance: Appearance = {
  theme: 'system',
  density: 'standard',
  fontSize: 15,
  lineHeight: 1.75,
  wide: false,
  miniToc: true,
  hoverPreview: true,
  reduceMotion: false,
};
export const appearanceKey = 'clipopo.appearance.v1';

function parsePreferences(value: unknown): Appearance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaultAppearance;
  const { theme, density, fontSize, lineHeight, wide, miniToc, hoverPreview, reduceMotion } =
    value as Record<string, unknown>;
  return {
    theme: theme === 'light' || theme === 'dark' ? theme : defaultAppearance.theme,
    density:
      density === 'compact' || density === 'comfortable' ? density : defaultAppearance.density,
    fontSize: fontSizes.find((size) => size === fontSize) ?? defaultAppearance.fontSize,
    lineHeight: lineHeights.find((height) => height === lineHeight) ?? defaultAppearance.lineHeight,
    wide: wide === true,
    miniToc: miniToc !== false,
    hoverPreview: hoverPreview !== false,
    reduceMotion: reduceMotion === true,
  };
}

function readPreferences(): Appearance {
  try {
    const value = window.localStorage.getItem(appearanceKey);
    return value ? parsePreferences(JSON.parse(value)) : defaultAppearance;
  } catch {
    return defaultAppearance;
  }
}

export function createAppearanceStore() {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const listeners = new Set<() => void>();
  let preferences = readPreferences();

  function resolveTheme() {
    return preferences.theme === 'system' ? (media.matches ? 'dark' : 'light') : preferences.theme;
  }

  function snapshot() {
    return { preferences, theme: resolveTheme() } as const;
  }
  let current = snapshot();

  function apply() {
    current = snapshot();
    const root = document.documentElement;
    if (root.dataset.theme !== current.theme) root.dataset.theme = current.theme;
    root.dataset.density = preferences.density;
    root.dataset.reduceMotion = String(preferences.reduceMotion);
    root.style.setProperty('--font-body', `${preferences.fontSize}px`);
    root.style.setProperty('--leading-body', String(preferences.lineHeight));
    for (const listener of listeners) listener();
  }

  function onSystemChange() {
    if (preferences.theme === 'system') apply();
  }

  function onStorage(event: StorageEvent) {
    if (event.key !== null && event.key !== appearanceKey) return;
    preferences = readPreferences();
    apply();
  }

  apply();
  media.addEventListener('change', onSystemChange);
  window.addEventListener('storage', onStorage);
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update(patch: Partial<Appearance>): boolean {
      preferences = parsePreferences({ ...preferences, ...patch });
      apply();
      try {
        window.localStorage.setItem(appearanceKey, JSON.stringify(preferences));
        return true;
      } catch {
        return false;
      }
    },
    dispose: () => {
      window.removeEventListener('storage', onStorage);
      media.removeEventListener('change', onSystemChange);
      listeners.clear();
    },
  };
}
