import type { LoggerPort } from '@clipopo/core';
import type { LocalStore } from './db/local-store.js';
import type { LocalDocument } from './db/types.js';
import type { MdMirrorService } from './mirror/md-mirror.js';

export function mutationSignal(store: LocalStore, cancellation?: AbortSignal): AbortSignal {
  return cancellation
    ? AbortSignal.any([store.workspaceSignal, cancellation])
    : store.workspaceSignal;
}

// SQLite has committed. Mirror failure must not turn a successful save into a retry.
export async function publishDocument(
  deps: {
    readonly logger: LoggerPort;
    readonly mdMirror: Pick<MdMirrorService, 'syncDocument'>;
    readonly onDocumentChanged?: () => void;
  },
  doc: LocalDocument,
): Promise<void> {
  if (doc.syncStatus === 'pending_upload' || doc.syncStatus === 'pending_cloud_revoke') {
    deps.onDocumentChanged?.();
  }
  try {
    await deps.mdMirror.syncDocument(doc);
  } catch (error) {
    deps.logger.warn('document saved but markdown mirror failed', { docId: doc.id, error });
  }
}
