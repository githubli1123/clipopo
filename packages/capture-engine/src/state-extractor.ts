import type { SiteSpec } from '@clipopo/shared';
import { getStateExtractor, type ExtractedPageState } from './extractors/registry.js';

export type { ExtractedPageState };

export interface StateExtractorConfig {
  readonly extractorId?: string;
  readonly maxMediaHints: number;
}

export function runPageStateExtractor(
  doc: Document,
  win: Record<string, unknown>,
  config: StateExtractorConfig,
): ExtractedPageState {
  const extractor = getStateExtractor(config.extractorId);
  if (!extractor) {
    return { metaHints: {}, mediaHints: [] };
  }
  return extractor(doc, win, config.maxMediaHints);
}

export function buildStateExtractorScript(spec: SiteSpec, maxMediaHints = 200): string {
  const extractor = getStateExtractor(spec.capture?.stateExtractorId);
  if (!extractor) {
    return '(() => ({ metaHints: {}, mediaHints: [] }))()';
  }
  return `(${extractor.toString()})(document, window, ${JSON.stringify(maxMediaHints)})`;
}
