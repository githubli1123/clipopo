import type {
  CaptureMediaHint,
  CaptureMetaHints,
  CleanDiagnostics,
  CleanRequest,
  CleanResult,
  CleanRule,
  CleanStrategy,
  CleanUsedImage,
  ClipDocMeta,
  MediaAsset,
  RuleMetaSelectors,
} from '@clipopo/shared';

export type {
  CaptureMediaHint,
  CaptureMetaHints,
  CleanDiagnostics,
  CleanRequest,
  CleanResult,
  CleanRule,
  CleanStrategy,
  CleanUsedImage,
  ClipDocMeta,
  MediaAsset,
  RuleMetaSelectors,
};

export interface SiteAdapter {
  readonly id: string;
  readonly name: string;
  match(url: URL): boolean;
  readonly contentSelector?: string;
  readonly removeSelectors?: readonly string[];
  readonly keepSelectors?: readonly string[];
  readonly metaSelectors?: RuleMetaSelectors;
  preprocess?(doc: Document, req: CleanRequest): void;
  extractMetadata?(doc: Document, req: CleanRequest): Partial<ClipDocMeta>;
  postprocess?(root: Element, req: CleanRequest): void;
}

export interface StandardizeOptions {
  readonly url: string;
  readonly contentSelector?: string;
  readonly strictContentSelector?: boolean;
}

export interface StandardizedOutput {
  readonly contentHtml: string;
  readonly meta: ClipDocMeta;
  readonly extractorType: string;
}

export interface StandardizerEngine {
  standardize(doc: Document, options: StandardizeOptions): Promise<StandardizedOutput | null>;
  toMarkdown(html: string, url: string): Promise<string>;
}

export interface ClipDocumentOptions {
  /** Optional url -> rewritten path/URI map (e.g. local assets/img-01.png or blob://<sha256>) */
  readonly imageMap?: ReadonlyMap<string, string>;
  /** Optional mediaId -> rewritten target map (e.g. media://m1 -> blob://<sha256> or assets/...) */
  readonly mediaMap?: ReadonlyMap<string, string>;
  /** Whether to prepend YAML frontmatter to the rendered Markdown (default: false) */
  readonly includeFrontmatter?: boolean;
  /** Override or extend built-in TS site adapters */
  readonly adapters?: readonly SiteAdapter[];
  /** Override default Defuddle-backed standardizer engine */
  readonly standardizer?: StandardizerEngine;
}
