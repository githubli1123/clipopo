export type {
  CleanRequest,
  CleanResult,
  CleanRule,
  CleanUsedImage,
  ClipDocMeta,
  RuleMetaSelectors,
} from '@clipopo/shared';

export interface ListItem {
  readonly text: string;
  readonly depth: number;
}

export type Block =
  | { readonly type: 'heading'; readonly level: number; readonly text: string }
  | { readonly type: 'paragraph'; readonly text: string }
  | { readonly type: 'image'; readonly src: string; readonly alt?: string }
  | { readonly type: 'quote'; readonly text: string }
  | { readonly type: 'list'; readonly ordered: boolean; readonly items: readonly ListItem[] }
  | { readonly type: 'code'; readonly lang?: string; readonly text: string }
  | {
      readonly type: 'table';
      readonly header: readonly string[];
      readonly rows: readonly (readonly string[])[];
    }
  | { readonly type: 'hr' };

export interface ClipDocumentOptions {
  /** Optional url -> rewritten path/URI map (e.g. local assets/img-01.png or blob://<sha256>) */
  readonly imageMap?: ReadonlyMap<string, string>;
  /** Whether to prepend YAML frontmatter to the rendered Markdown (default: false) */
  readonly includeFrontmatter?: boolean;
}
