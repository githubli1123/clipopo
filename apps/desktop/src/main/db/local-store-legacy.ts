import type { EffectiveSyncPolicy } from '@clipopo/shared';
import type { LocalStore } from './local-store.js';
import { mapDocumentRow } from './local-store-sync.js';
import type { LocalDocument } from './types.js';

export interface LegacyLocalDataSummary {
  readonly unownedCount: number;
  readonly localOnlyCount: number;
  readonly conflictCount: number;
  readonly pendingRevokeCount: number;
  readonly totalCount: number;
}

type LegacyCategory = 'unowned' | 'conflict' | 'pending_revoke' | 'local_only' | null;

function classifyLegacyDoc(doc: LocalDocument, defaultPolicy: EffectiveSyncPolicy): LegacyCategory {
  if (doc.deletedAt !== null) {
    return null;
  }
  if (doc.ownerUserId === null) {
    return 'unowned';
  }
  if (doc.syncStatus === 'conflict' || doc.conflictOf !== null) {
    return 'conflict';
  }
  if (doc.syncStatus === 'pending_cloud_revoke') {
    return 'pending_revoke';
  }
  const effectiveLocal =
    doc.syncPolicy === 'local_only' ||
    (doc.syncPolicy === 'inherit' && defaultPolicy === 'local_only') ||
    (doc.syncStatus === 'local' && doc.baseVersion === 0);
  return effectiveLocal ? 'local_only' : null;
}

function queryAllLiveDocuments(localStore: LocalStore): LocalDocument[] {
  return localStore
    .getDatabase()
    .prepare('SELECT * FROM documents WHERE deleted_at IS NULL ORDER BY updated_at DESC')
    .all()
    .map(mapDocumentRow);
}

export function getLegacyLocalDataSummary(localStore: LocalStore): LegacyLocalDataSummary {
  const defaultPolicy = localStore.getDefaultSyncPolicy();
  const docs = queryAllLiveDocuments(localStore);
  let unownedCount = 0;
  let localOnlyCount = 0;
  let conflictCount = 0;
  let pendingRevokeCount = 0;

  for (const doc of docs) {
    const kind = classifyLegacyDoc(doc, defaultPolicy);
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

export function listLegacyLocalDocuments(localStore: LocalStore): LocalDocument[] {
  const defaultPolicy = localStore.getDefaultSyncPolicy();
  return queryAllLiveDocuments(localStore).filter(
    (doc) => classifyLegacyDoc(doc, defaultPolicy) !== null,
  );
}

export function deleteLegacyLocalDocumentsByIds(
  localStore: LocalStore,
  ids: readonly string[],
): number {
  if (ids.length === 0) {
    return 0;
  }
  const allowedIds = new Set(listLegacyLocalDocuments(localStore).map((d) => d.id));
  const targetIds = [...new Set(ids)].filter((id) => allowedIds.has(id));
  if (targetIds.length === 0) {
    return 0;
  }

  const db = localStore.getDatabase();
  db.exec('BEGIN IMMEDIATE');
  try {
    const stmt = db.prepare('DELETE FROM documents WHERE id = ?');
    let deleted = 0;
    for (const id of targetIds) {
      const res = stmt.run(id);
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
