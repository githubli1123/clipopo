import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { SyncPolicy } from '@clipopo/shared';
import { mergeDocumentAssetHashes } from './blob-refs.js';
import { LocalStore } from './local-store.js';
import { normalizeOptionalFolderPath } from './local-store-sync.js';
import { documentScope } from './workspace.js';
import type { CreateLocalDocumentInput, LocalDocument, UpdateLocalDocumentPatch } from './types.js';

// Fixtures for pre-upgrade databases and isolated media tests. The desktop cache has no local write API.
export class TestLocalStore extends LocalStore {
  createDocument(input: CreateLocalDocumentInput): LocalDocument {
    const now = new Date().toISOString();
    const id = input.id ?? randomUUID();
    const session = this.getAuthSession();
    const policy: SyncPolicy = input.syncPolicy ?? 'inherit';
    const wordCount = input.wordCount ?? input.contentMd.replace(/\s+/g, '').length;
    const mediaManifest = input.mediaManifest ?? [];
    const assetHashes = mergeDocumentAssetHashes(input.assetHashes, input.contentMd, mediaManifest);
    const folderPath = normalizeOptionalFolderPath(input.folderPath);

    this.getDatabase()
      .prepare(
        `INSERT INTO documents (
          cache_key, workspace, id, owner_user_id, kind, title, content_md, folder_path, tags_json, source_url, author, published_at,
          clip_rule, word_count, asset_hashes_json, media_manifest_json, sync_policy, sync_status,
          base_version, local_rev, conflict_of, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'local', 0, 1, NULL, ?, ?, NULL)`,
      )
      .run(
        randomUUID(),
        documentScope(session),
        id,
        session?.user.id ?? null,
        input.kind,
        input.title,
        input.contentMd,
        folderPath,
        JSON.stringify(input.tags ?? []),
        input.sourceUrl ?? null,
        input.author ?? null,
        input.publishedAt ?? null,
        input.clipRule ?? null,
        wordCount,
        JSON.stringify(assetHashes),
        JSON.stringify(mediaManifest),
        policy,
        now,
        now,
      );

    const created = this.getDocument(id);
    if (!created) {
      throw new Error(`Failed to read created document ${id}`);
    }
    return created;
  }

  updateDocument(id: string, patch: UpdateLocalDocumentPatch): LocalDocument | null {
    const existing = this.getDocument(id);
    if (!existing) {
      return null;
    }
    if (existing.syncSeq !== undefined) throw new Error('云端文档只能通过服务端修改');
    applyDocumentUpdateInDb(
      this.getDatabase(),
      existing,
      documentScope(this.getAuthSession()),
      patch,
    );
    return this.getDocument(id);
  }

  updateDocumentAtomic(
    id: string,
    updater: (latest: LocalDocument) => UpdateLocalDocumentPatch | null,
  ): LocalDocument | null {
    const latest = this.getDocument(id);
    if (!latest || latest.deletedAt) return null;
    const patch = updater(latest);
    return patch ? this.updateDocument(id, patch) : latest;
  }

  softDeleteDocument(id: string): LocalDocument | null {
    const now = new Date().toISOString();
    const result = this.getDatabase()
      .prepare(
        `UPDATE documents SET deleted_at = ?, sync_status = 'deleted', local_rev = local_rev + 1, updated_at = ?
       WHERE workspace = ? AND id = ? AND sync_seq IS NULL`,
      )
      .run(now, now, documentScope(this.getAuthSession()), id);
    return result.changes ? this.getDocument(id) : null;
  }
}

function applyDocumentUpdateInDb(
  db: DatabaseSync,
  existing: LocalDocument,
  workspace: string,
  patch: UpdateLocalDocumentPatch,
): void {
  const now = new Date().toISOString();
  const nextTitle = patch.title ?? existing.title;
  const nextContent = patch.contentMd ?? existing.contentMd;
  const nextFolderPath =
    patch.folderPath !== undefined
      ? normalizeOptionalFolderPath(patch.folderPath)
      : existing.folderPath;
  const nextTags = patch.tags ?? existing.tags;
  const nextSourceUrl = patch.sourceUrl !== undefined ? patch.sourceUrl : existing.sourceUrl;
  const nextAuthor = patch.author !== undefined ? patch.author : existing.author;
  const nextPublishedAt =
    patch.publishedAt !== undefined ? patch.publishedAt : existing.publishedAt;
  const nextClipRule = patch.clipRule !== undefined ? patch.clipRule : existing.clipRule;
  const nextManifest = patch.mediaManifest ?? existing.mediaManifest;
  const nextAssets =
    patch.assetHashes !== undefined
      ? [...patch.assetHashes]
      : patch.contentMd !== undefined || patch.mediaManifest !== undefined
        ? mergeDocumentAssetHashes(undefined, nextContent, nextManifest)
        : [...existing.assetHashes];
  const nextWords = patch.wordCount ?? nextContent.replace(/\s+/g, '').length;
  db.prepare(
    `UPDATE documents
     SET title = ?, content_md = ?, folder_path = ?, tags_json = ?, source_url = ?, author = ?,
         published_at = ?, clip_rule = ?, word_count = ?,
         asset_hashes_json = ?, media_manifest_json = ?,
         local_rev = local_rev + 1, updated_at = ?
     WHERE workspace = ? AND id = ? AND sync_seq IS NULL`,
  ).run(
    nextTitle,
    nextContent,
    nextFolderPath,
    JSON.stringify(nextTags),
    nextSourceUrl,
    nextAuthor,
    nextPublishedAt,
    nextClipRule,
    nextWords,
    JSON.stringify(nextAssets),
    JSON.stringify(nextManifest),
    now,
    workspace,
    existing.id,
  );
}
