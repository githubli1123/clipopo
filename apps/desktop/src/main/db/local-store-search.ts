import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { RECYCLE_BIN_RETENTION_DAYS, type DocumentKind } from '@clipopo/shared';
import { asNullableString, asNumber, asString, asStringArray } from './local-store-kv.js';
import { toDocumentKind } from './local-store-sync.js';
import type { LocalDocumentSummary } from './types.js';

export interface DocumentSearchFilter {
  readonly kind?: DocumentKind;
  readonly query?: string;
  readonly includeDeleted?: boolean;
  readonly deletedOnly?: boolean;
}

const SUMMARY_COLUMNS = `
  d.id, d.owner_user_id, d.kind, d.title, d.folder_path, d.tags_json, d.source_url, d.author,
  d.published_at, d.clip_rule, d.word_count, d.asset_hashes_json,
  d.base_version, d.sync_seq, d.has_previous_snapshot, d.local_rev, d.created_at,
  d.updated_at, d.deleted_at
`;

export function mapDocumentSummaryRow(row: Record<string, SQLOutputValue>): LocalDocumentSummary {
  return {
    id: asString(row['id']),
    ownerUserId: asString(row['owner_user_id']),
    kind: toDocumentKind(asString(row['kind'])),
    title: asString(row['title']),
    folderPath: asNullableString(row['folder_path']),
    tags: asStringArray(row['tags_json']),
    sourceUrl: asNullableString(row['source_url']),
    author: asNullableString(row['author']),
    publishedAt: asNullableString(row['published_at']),
    clipRule: asNullableString(row['clip_rule']),
    wordCount: asNumber(row['word_count']),
    assetHashes: asStringArray(row['asset_hashes_json']),
    syncStatus: row['deleted_at'] === null ? 'synced' : 'deleted',
    baseVersion: asNumber(row['base_version']),
    syncSeq: asNumber(row['sync_seq']),
    hasPreviousSnapshot: row['has_previous_snapshot'] === 1,
    localRev: asNumber(row['local_rev'], 1),
    createdAt: asString(row['created_at']),
    updatedAt: asString(row['updated_at']),
    deletedAt: asNullableString(row['deleted_at']),
  };
}

function escapeLikeTerm(term: string): string {
  return `%${term.toLowerCase().replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

export function listDocumentSummariesInDb(
  db: DatabaseSync,
  workspace: string,
  filter?: DocumentSearchFilter,
): LocalDocumentSummary[] {
  const where: string[] = ['d.workspace = ?'];
  const params: SQLInputValue[] = [workspace];
  let joinClause = '';

  if (filter?.deletedOnly) {
    where.push("julianday(d.deleted_at) > julianday('now') - ?");
    params.push(RECYCLE_BIN_RETENTION_DAYS);
  } else if (!filter?.includeDeleted) {
    where.push('d.deleted_at IS NULL');
  }
  if (filter?.kind) {
    where.push('d.kind = ?');
    params.push(filter.kind);
  }

  const rawQuery = filter?.query?.trim() ?? '';
  if (rawQuery.length > 0) {
    const terms = rawQuery.split(/\s+/).filter((t) => t.length > 0);
    const canUseFts = terms.length > 0 && terms.every((t) => t.length >= 3);
    if (canUseFts) {
      joinClause = 'JOIN documents_fts ON d.rowid = documents_fts.rowid';
      const ftsMatch = terms.map((t) => `"${t.replace(/"/g, '""')}"`).join(' ');
      where.push('documents_fts MATCH ?');
      params.push(ftsMatch);
    } else {
      for (const term of terms) {
        const pattern = escapeLikeTerm(term);
        where.push(
          "(LOWER(d.title) LIKE ? ESCAPE '\\' OR LOWER(d.content_md) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(d.source_url, '')) LIKE ? ESCAPE '\\' OR LOWER(d.tags_json) LIKE ? ESCAPE '\\')",
        );
        params.push(pattern, pattern, pattern, pattern);
      }
    }
  }

  const sql = `
    SELECT ${SUMMARY_COLUMNS}
    FROM documents d
    ${joinClause}
    WHERE ${where.join(' AND ')}
    ORDER BY ${filter?.deletedOnly ? 'd.deleted_at' : 'd.updated_at'} DESC
  `;
  return db
    .prepare(sql)
    .all(...params)
    .map(mapDocumentSummaryRow);
}
