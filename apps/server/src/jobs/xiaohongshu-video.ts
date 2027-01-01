import { isXiaohongshuVideoPost } from '@clipopo/shared';
import type { OkCleanResult } from '../db/schema.js';

// Use only the server-cleaned manifest. Galleries and incomplete posts stay articles.
export function xiaohongshuMainVideo(url: string, cleaned: OkCleanResult | null) {
  if (
    cleaned?.rule !== 'xiaohongshu' ||
    !cleaned.finalUrl ||
    !isXiaohongshuVideoPost(url, cleaned.finalUrl) ||
    cleaned.diagnostics?.fallbackFrom ||
    cleaned.media.length !== 1
  )
    return;
  const reconciliation = cleaned.diagnostics?.mediaReconciliation;
  if (reconciliation?.candidateCount !== 1 || reconciliation.missing.length) return;
  const [asset] = cleaned.media;
  return asset?.kind === 'video' &&
    asset.provider === 'xiaohongshu' &&
    asset.role === 'content' &&
    asset.status !== 'failed' &&
    asset.archiveState !== 'failed'
    ? asset
    : undefined;
}
