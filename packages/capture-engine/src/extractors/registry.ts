import { extractXiaohongshuState, type ExtractedPageState } from './xiaohongshu-extractor.js';

export type { ExtractedPageState };

export type StateExtractorFn = (
  doc: Document,
  win: Record<string, unknown>,
  maxMediaHints: number,
) => ExtractedPageState;

export const BUILTIN_STATE_EXTRACTORS: ReadonlyMap<string, StateExtractorFn> = new Map([
  ['xiaohongshu', extractXiaohongshuState],
]);

export function getStateExtractor(extractorId?: string): StateExtractorFn | null {
  if (!extractorId) {
    return null;
  }
  return BUILTIN_STATE_EXTRACTORS.get(extractorId) ?? null;
}
