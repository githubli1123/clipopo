import type { DatabaseSync } from 'node:sqlite';
import {
  resolveEffectiveSyncPolicy,
  type EffectiveSyncPolicy,
  type SyncStatus,
} from '@clipopo/shared';
import { mapDocumentRow } from './local-store-sync.js';

export function claimUnownedDocumentsInDb(
  db: DatabaseSync,
  userId: string,
  defaultPolicy: EffectiveSyncPolicy,
): number {
  const now = new Date().toISOString();
  const rows = db
    .prepare('SELECT * FROM documents WHERE owner_user_id IS NULL')
    .all()
    .map(mapDocumentRow);

  const stmt = db.prepare(
    'UPDATE documents SET owner_user_id = ?, sync_status = ?, updated_at = ? WHERE id = ?',
  );
  let claimed = 0;
  for (const doc of rows) {
    const effective = resolveEffectiveSyncPolicy(doc.syncPolicy, defaultPolicy);
    const nextStatus: SyncStatus =
      doc.deletedAt === null && effective === 'cloud_sync' && doc.syncStatus === 'local'
        ? 'pending_upload'
        : doc.syncStatus;
    stmt.run(userId, nextStatus, now, doc.id);
    claimed++;
  }
  return claimed;
}

export function reconcileInheritSyncPoliciesInDb(
  db: DatabaseSync,
  ownerId: string | null,
  policy: EffectiveSyncPolicy,
): number {
  const candidates = (
    ownerId === null
      ? db
          .prepare(
            "SELECT * FROM documents WHERE owner_user_id IS NULL AND sync_policy = 'inherit' AND deleted_at IS NULL AND sync_status != 'conflict'",
          )
          .all()
      : db
          .prepare(
            "SELECT * FROM documents WHERE owner_user_id = ? AND sync_policy = 'inherit' AND deleted_at IS NULL AND sync_status != 'conflict'",
          )
          .all(ownerId)
  ).map(mapDocumentRow);

  const now = new Date().toISOString();
  const updateStmt = db.prepare(
    'UPDATE documents SET sync_status = ?, local_rev = local_rev + 1, updated_at = ? WHERE id = ?',
  );
  let updatedCount = 0;

  for (const doc of candidates) {
    let nextStatus: SyncStatus | null = null;
    if (policy === 'cloud_sync' && doc.syncStatus === 'local') {
      nextStatus = 'pending_upload';
    } else if (policy === 'local_only') {
      if (doc.baseVersion > 0 && doc.syncStatus !== 'pending_cloud_revoke') {
        nextStatus = 'pending_cloud_revoke';
      } else if (doc.baseVersion === 0 && doc.syncStatus === 'pending_upload') {
        nextStatus = 'local';
      }
    }
    if (nextStatus !== null) {
      updateStmt.run(nextStatus, now, doc.id);
      updatedCount++;
    }
  }
  return updatedCount;
}
