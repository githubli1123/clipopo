import type { CaptureMediaHint, CaptureMetaHints, CaptureProfile } from '@clipopo/shared';

export interface CaptureOptions {
  readonly profile: Exclude<CaptureProfile, 'raw_html'>;
  readonly lazyScroll: boolean;
  readonly scrollStepPx: number;
  readonly scrollDelayMs: number;
  readonly maxScrollSteps: number;
  readonly settleMs: number;
  readonly markHiddenElements: boolean;
  readonly flattenShadowDom: boolean;
  readonly preserveVideos: boolean;
  readonly whitelistedEmbedHosts: readonly string[];
  readonly maxMediaHints: number;
}

export interface RawCapturedSnapshot {
  readonly html: string;
  readonly pageTitle: string;
  readonly metaHints: CaptureMetaHints;
  readonly mediaHints: CaptureMediaHint[];
}

export interface CapturedPageResult extends RawCapturedSnapshot {
  readonly finalUrl: string;
  readonly profile: CaptureProfile;
}

export interface CaptureDriver {
  capture(url: string, options?: Partial<CaptureOptions>): Promise<CapturedPageResult>;
}
