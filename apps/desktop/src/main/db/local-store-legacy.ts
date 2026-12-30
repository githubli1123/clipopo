import type { LocalStore } from './local-store.js';
import { mapDocumentRow } from './local-store-sync.js';
import type { LocalDocument } from './types.js';
import { documentScope } from './workspace.js';

export interface LegacyLocalDataSummary {
  readonly unownedCount: number;
  readonly localOnlyCount: number;
  readonly conflictCount: number;
  readonly pendingRevokeCount: number;
  readonly totalCount: number;
}

type LegacyCategory = 'unowned' | 'conflict' | 'pending_revoke' | 'local_only';

function classifyLegacyDoc(doc: LocalDocument): LegacyCategory {
  if (doc.ownerUserId === null) return 'unowned';
  if (doc.syncStatus === 'conflict' || doc.conflictOf !== null) return 'conflict';
  if (doc.syncStatus === 'pending_cloud_revoke') return 'pending_revoke';
  // Pre-upgrade drafts still waiting for upload must be kept for explicit export.
  return 'local_only';
}

const LEGACY_ROWS = `sync_seq IS NULL AND deleted_at IS NULL
  AND (owner_user_id IS NULL OR workspace = ? OR (workspace = '' AND owner_user_id = ?))`;

export function listLegacyLocalDocuments(localStore: LocalStore): LocalDocument[] {
  const session = localStore.getAuthSession();
  return localStore
    .getDatabase()
    .prepare(`SELECT * FROM documents WHERE ${LEGACY_ROWS} ORDER BY updated_at DESC`)
    .all(documentScope(session), session?.user.id ?? null)
    .map(mapDocumentRow);
}

export function getLegacyLocalDataSummary(localStore: LocalStore): LegacyLocalDataSummary {
  const docs = listLegacyLocalDocuments(localStore);
  let unownedCount = 0;
  let localOnlyCount = 0;
  let conflictCount = 0;
  let pendingRevokeCount = 0;

  for (const doc of docs) {
    const kind = classifyLegacyDoc(doc);
    if (kind === 'unowned') unownedCount += 1;
    else if (kind === 'local_only') localOnlyCount += 1;
    else if (kind === 'conflict') conflictCount += 1;
    else if (kind === 'pending_revoke') pendingRevokeCount += 1;
  }

  return {
    unownedCount,
    localOnlyCount,
    conflictCount,
    pendingRevokeCount,
    totalCount: unownedCount + localOnlyCount + conflictCount + pendingRevokeCount,
  };
}

export function deleteLegacyLocalDocumentsByIds(
  localStore: LocalStore,
  ids: readonly string[],
): number {
  if (ids.length === 0) {
    return 0;
  }
  const session = localStore.getAuthSession();
  const workspace = documentScope(session);
  const db = localStore.getDatabase();
  db.exec('BEGIN IMMEDIATE');
  try {
    const stmt = db.prepare(`DELETE FROM documents WHERE id = ? AND ${LEGACY_ROWS}`);
    let deleted = 0;
    for (const id of new Set(ids)) {
      const res = stmt.run(id, workspace, session?.user.id ?? null);
      if (Number(res.changes) > 0) {
        deleted += 1;
      }
    }
    db.exec('COMMIT');
    return deleted;
  } catch (error: unknown) {
    if (db.isTransaction) {
      db.exec('ROLLBACK');
    }
    throw error;
  }
}
