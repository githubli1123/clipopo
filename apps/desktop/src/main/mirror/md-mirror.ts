import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { workspaceKey } from '../db/workspace.js';
import { openMirror } from './managed-files.js';
import type { LoggerPort } from '@clipopo/core';
import { replaceMarkdownMediaRefs, rewriteImageUrls, type MediaAsset } from '@clipopo/shared';
import {
  extractBlobHashesFromMarkdown,
  extractBlobHashesFromMediaManifest,
} from '../db/blob-refs.js';
import type { LocalStore } from '../db/local-store.js';
import type { LocalDocument } from '../db/types.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import { extFromMime } from '../storage/mime.js';

function safeSlug(raw: string, max = 60): string {
  return (
    (raw || 'untitled')
      .replace(/[\\/:*?"<>|#%&{}$!'@+`=]/g, ' ')
      .replace(/\s+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, max) || 'untitled'
  );
}

function escapeYaml(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[\r\n]+/g, ' ');
}

function buildMirrorFrontmatter(doc: LocalDocument): string {
  const lines = [
    '---',
    `id: "${escapeYaml(doc.id)}"`,
    `title: "${escapeYaml(doc.title)}"`,
    `kind: "${doc.kind}"`,
  ];
  if (doc.folderPath) {
    lines.push(`folder: "${escapeYaml(doc.folderPath)}"`);
  }
  if (doc.sourceUrl) {
    lines.push(`source: "${escapeYaml(doc.sourceUrl)}"`);
  }
  if (doc.author) {
    lines.push(`author: "${escapeYaml(doc.author)}"`);
  }
  if (doc.tags.length > 0) {
    lines.push(`tags: [${doc.tags.map((t) => `"${escapeYaml(t)}"`).join(', ')}]`);
  }
  lines.push(`updated: "${escapeYaml(doc.updatedAt)}"`, '---', '');
  return lines.join('\n');
}

function renderMirrorMediaPlaceholder(
  asset: MediaAsset,
  alt: string,
  blobRelByHash: ReadonlyMap<string, string>,
): string {
  const label = (alt || asset.title || asset.alt || asset.kind).replace(/[\r\n[\]]+/g, ' ').trim();
  const mainRel = asset.blobHash ? blobRelByHash.get(asset.blobHash.toLowerCase()) : undefined;
  const posterRel = asset.posterBlobHash
    ? blobRelByHash.get(asset.posterBlobHash.toLowerCase())
    : undefined;

  if (asset.kind === 'live_photo') {
    const motion = asset.motionBlobHash && blobRelByHash.get(asset.motionBlobHash.toLowerCase());
    const still = '![' + label + '](' + (mainRel ?? asset.sourceUrl) + ')';
    if (motion) return still + '\n\n![[' + motion + ']]';
    return asset.motionUrl ? still + '\n\n[▶ 动态片段](' + asset.motionUrl + ')' : still;
  }
  if (asset.kind === 'video' || asset.kind === 'embed') {
    if (mainRel) {
      return `![[${mainRel}]]`;
    }
    if (posterRel) {
      return `[![${label}](${posterRel})](${asset.sourceUrl})`;
    }
    return `[▶ ${label}](${asset.sourceUrl})`;
  }

  if (asset.kind === 'audio') {
    return mainRel ? `![[${mainRel}]]` : `[🔊 ${label}](${asset.sourceUrl})`;
  }

  if (mainRel) {
    return `![${label}](${mainRel})`;
  }
  return `![${label}](${asset.sourceUrl})`;
}

function rewriteMirrorMediaRefs(
  markdown: string,
  mediaManifest: readonly MediaAsset[],
  blobRelByHash: ReadonlyMap<string, string>,
): string {
  if (mediaManifest.length === 0) {
    return markdown;
  }
  const byId = new Map(mediaManifest.map((m) => [m.id, m]));
  return replaceMarkdownMediaRefs(markdown, (mediaId, alt) => {
    const asset = byId.get(mediaId);
    return asset ? renderMirrorMediaPlaceholder(asset, alt, blobRelByHash) : null;
  });
}

export class MdMirrorService {
  private readonly pendingByDoc = new Map<string, Promise<void>>();

  constructor(
    private readonly localStore: LocalStore,
    private readonly casStore: CasBlobStore,
    private readonly logger: LoggerPort,
  ) {}

  syncDocument(doc: LocalDocument): Promise<void> {
    const scope = this.localStore.workspaceSignal;
    const previous = this.pendingByDoc.get(doc.id) ?? Promise.resolve();
    const run = previous
      .catch(() => undefined)
      .then(() => (scope.aborted ? undefined : this.syncDocumentInternal(doc)));
    this.pendingByDoc.set(doc.id, run);
    return run.finally(() => {
      if (this.pendingByDoc.get(doc.id) === run) {
        this.pendingByDoc.delete(doc.id);
      }
    });
  }

  private async syncDocumentInternal(doc: LocalDocument): Promise<void> {
    const config = this.localStore.getMirrorConfig();
    if (!config.enabled || !config.targetDir.trim()) {
      return;
    }

    const absRoot = resolve(config.targetDir);
    const shortId = doc.id.slice(0, 8).replace(/[^a-zA-Z0-9_-]/g, '_');
    const folderName = `${safeSlug(doc.title)}-${shortId}`;
    const desiredRelPath = doc.folderPath ? `${doc.folderPath}/${folderName}` : folderName;
    const key = workspaceKey(
      JSON.stringify(['mirror', absRoot, doc.id]),
      this.localStore.getAuthSession(),
    );
    await mkdir(absRoot, { recursive: true });
    const mirror = await openMirror(
      this.localStore,
      absRoot,
      key,
      desiredRelPath,
      doc.deletedAt !== null,
    );
    if (!mirror) return;

    const allHashes = new Set([
      ...extractBlobHashesFromMarkdown(doc.contentMd),
      ...extractBlobHashesFromMediaManifest(doc.mediaManifest),
    ]);
    const replacements = new Map<string, string>();
    const blobRelByHash = new Map<string, string>();

    for (const rawHash of allHashes) {
      const hash = rawHash.toLowerCase();
      const blob = await this.casStore.readBytes(hash);
      if (!blob) {
        continue;
      }
      const relPath = `assets/${hash.slice(0, 12)}.${extFromMime(blob.mimeType)}`;
      await mirror.asset(relPath, blob.data, hash);
      replacements.set(`blob://${hash}`, relPath);
      blobRelByHash.set(hash, relPath);
    }

    let bodyMd = rewriteImageUrls(doc.contentMd, replacements);
    bodyMd = rewriteMirrorMediaRefs(bodyMd, doc.mediaManifest, blobRelByHash);
    const fullMd = `${buildMirrorFrontmatter(doc)}\n${bodyMd}\n`;
    await mirror.commit(fullMd);
  }

  async mirrorAll(): Promise<{ readonly mirrored: number }> {
    const config = this.localStore.getMirrorConfig();
    if (!config.enabled || !config.targetDir.trim()) {
      return { mirrored: 0 };
    }
    const scope = this.localStore.workspaceSignal;
    const docs = this.localStore.listDocuments({ includeDeleted: false });
    let mirrored = 0;
    for (const doc of docs) {
      if (scope.aborted) break;
      try {
        await this.syncDocument(doc);
        mirrored++;
      } catch (error: unknown) {
        this.logger.warn('failed to mirror document to markdown', { docId: doc.id, error });
      }
    }
    return { mirrored };
  }
}
