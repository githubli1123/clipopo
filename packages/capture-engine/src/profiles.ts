import type { ScrollPreset } from '@clipopo/shared';
import type { CaptureOptions } from './types.js';

export const DEFAULT_EMBED_HOSTS: readonly string[] = [
  'youtube.com',
  'www.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'youtu.be',
  'player.bilibili.com',
  'bilibili.com',
  'www.bilibili.com',
  'player.vimeo.com',
  'vimeo.com',
  'fast.wistia.net',
  'wistia.net',
  'wistia.com',
  'www.loom.com',
  'loom.com',
];

export const DESKTOP_CAPTURE_OPTIONS: CaptureOptions = {
  profile: 'desktop',
  lazyScroll: true,
  scrollStepPx: 800,
  scrollDelayMs: 120,
  maxScrollSteps: 60,
  settleMs: 600,
  markHiddenElements: true,
  flattenShadowDom: true,
  preserveVideos: true,
  whitelistedEmbedHosts: DEFAULT_EMBED_HOSTS,
  maxMediaHints: 200,
};

export const MOBILE_CAPTURE_OPTIONS: CaptureOptions = {
  profile: 'mobile',
  lazyScroll: true,
  scrollStepPx: 600,
  scrollDelayMs: 100,
  maxScrollSteps: 8,
  settleMs: 400,
  markHiddenElements: true,
  flattenShadowDom: false,
  preserveVideos: true,
  whitelistedEmbedHosts: DEFAULT_EMBED_HOSTS,
  maxMediaHints: 100,
};

export const EXTENSION_CAPTURE_OPTIONS: CaptureOptions = {
  profile: 'extension',
  lazyScroll: false,
  scrollStepPx: 800,
  scrollDelayMs: 80,
  maxScrollSteps: 10,
  settleMs: 250,
  markHiddenElements: true,
  flattenShadowDom: true,
  preserveVideos: true,
  whitelistedEmbedHosts: DEFAULT_EMBED_HOSTS,
  maxMediaHints: 200,
};

const PROFILE_DEFAULTS = {
  desktop: DESKTOP_CAPTURE_OPTIONS,
  mobile: MOBILE_CAPTURE_OPTIONS,
  extension: EXTENSION_CAPTURE_OPTIONS,
} as const;

export function resolveCaptureOptions(overrides?: Partial<CaptureOptions>): CaptureOptions {
  const profile = overrides?.profile ?? 'desktop';
  const base = PROFILE_DEFAULTS[profile];
  return {
    ...base,
    ...overrides,
    profile,
    whitelistedEmbedHosts: overrides?.whitelistedEmbedHosts ?? base.whitelistedEmbedHosts,
  };
}

export function scrollOptionsForPreset(preset: ScrollPreset): Partial<CaptureOptions> {
  switch (preset) {
    case 'article_long':
      return {
        lazyScroll: true,
        scrollStepPx: 800,
        scrollDelayMs: 120,
        maxScrollSteps: 60,
        settleMs: 600,
      };
    case 'gallery_light':
      return {
        lazyScroll: true,
        scrollStepPx: 600,
        scrollDelayMs: 80,
        maxScrollSteps: 4,
        settleMs: 300,
      };
    case 'default':
      return {
        lazyScroll: true,
        scrollStepPx: 800,
        scrollDelayMs: 100,
        maxScrollSteps: 25,
        settleMs: 400,
      };
  }
}
