// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appearanceKey, createAppearanceStore, defaultAppearance } from './preferences.js';

class TestMedia extends EventTarget {
  matches = false;
  setDark(dark: boolean) {
    this.matches = dark;
    this.dispatchEvent(new Event('change'));
  }
}

describe('local appearance', () => {
  let media: TestMedia;
  let store: ReturnType<typeof createAppearanceStore>;
  beforeEach(() => {
    media = new TestMedia();
    vi.stubGlobal('matchMedia', () => media);
    window.localStorage.clear();
  });
  afterEach(() => {
    store.dispose();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('applies system dark before rendering and ignores OS changes while pinned', () => {
    media.setDark(true);
    store = createAppearanceStore();
    const notify = vi.fn();
    const stop = store.subscribe(notify);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(store.getSnapshot().preferences.theme).toBe('system');
    media.setDark(false);
    expect(document.documentElement.dataset.theme).toBe('light');
    store.update({ theme: 'dark' });
    media.setDark(true);
    media.setDark(false);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().theme).toBe('dark');
    store.update({ theme: 'system' });
    expect(store.getSnapshot().theme).toBe('light');
    stop();
    media.setDark(true);
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it('restores custom preferences, clears them and unsubscribes on disposal', () => {
    store = createAppearanceStore();
    const saved = {
      ...defaultAppearance,
      theme: 'dark',
      density: 'compact',
      fontSize: 18,
      lineHeight: 2,
      wide: true,
      miniToc: false,
      hoverPreview: false,
      reduceMotion: true,
    } as const;
    expect(store.update(saved)).toBe(true);
    store.dispose();
    store = createAppearanceStore();
    expect(store.getSnapshot().preferences).toEqual(saved);
    expect(document.documentElement.dataset).toMatchObject({
      density: 'compact',
      reduceMotion: 'true',
      theme: 'dark',
    });
    expect(document.documentElement.style.getPropertyValue('--font-body')).toBe('18px');
    expect(document.documentElement.style.getPropertyValue('--leading-body')).toBe('2');
    window.localStorage.clear();
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(store.getSnapshot().preferences).toEqual(defaultAppearance);
    store.dispose();
    media.setDark(true);
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('recovers from malformed data and syncs valid fields on cross-window writes', () => {
    window.localStorage.setItem(appearanceKey, '{');
    store = createAppearanceStore();
    expect(store.getSnapshot().preferences).toEqual(defaultAppearance);
    window.localStorage.setItem(
      appearanceKey,
      JSON.stringify({
        theme: 'dark',
        fontSize: 250,
        lineHeight: 1.54,
        wide: 'true',
        density: 'narrow',
      }),
    );
    window.dispatchEvent(new StorageEvent('storage', { key: 'other' }));
    expect(store.getSnapshot().theme).toBe('light');
    window.dispatchEvent(new StorageEvent('storage', { key: appearanceKey }));
    expect(store.getSnapshot().preferences).toEqual({ ...defaultAppearance, theme: 'dark' });
  });

  it('keeps changes in memory when local storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('unavailable');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    store = createAppearanceStore();
    expect(store.update({ theme: 'dark' })).toBe(false);
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});
