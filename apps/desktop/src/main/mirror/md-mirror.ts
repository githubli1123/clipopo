import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { rewriteImageUrls } from '@clipopo/clip-engine';
import type { LoggerPort } from '@clipopo/core';
import { extractBlobHashesFromMarkdown } from '../db/blob-refs.js';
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

export class MdMirrorService {
  private readonly pendingByDoc = new Map<string, Promise<void>>();

  constructor(
    private readonly localStore: LocalStore,
    private readonly casStore: CasBlobStore,
    private readonly logger: LoggerPort,
  ) {}

  syncDocument(doc: LocalDocument): Promise<void> {
    const previous = this.pendingByDoc.get(doc.id) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(() => this.syncDocumentInternal(doc));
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
    const shortId = doc.id.slice(0, 8);
    const folderName = `${safeSlug(doc.title)}-${shortId}`;
    const docDir = resolve(absRoot, folderName);
    if (!docDir.startsWith(absRoot)) {
      return;
    }

    await mkdir(absRoot, { recursive: true });
    await this.cleanupStaleFolders(absRoot, shortId, folderName);

    if (doc.deletedAt !== null) {
      await rm(docDir, { recursive: true, force: true });
      return;
    }

    const assetsDir = join(docDir, 'assets');
    await mkdir(assetsDir, { recursive: true });

    const replacements = new Map<string, string>();
    for (const hash of extractBlobHashesFromMarkdown(doc.contentMd)) {
      const blob = await this.casStore.readBytes(hash);
      if (!blob) {
        continue;
      }
      const relPath = `assets/${hash.slice(0, 12)}.${extFromMime(blob.mimeType)}`;
      await writeFile(join(docDir, relPath), blob.data);
      replacements.set(`blob://${hash}`, relPath);
    }

    const bodyMd = rewriteImageUrls(doc.contentMd, replacements);
    const fullMd = `${buildMirrorFrontmatter(doc)}\n${bodyMd}\n`;
    const tmpFile = join(docDir, `.tmp-${randomUUID()}.md`);
    await writeFile(tmpFile, fullMd, 'utf8');
    await rename(tmpFile, join(docDir, 'index.md'));
  }

  async mirrorAll(): Promise<{ readonly mirrored: number }> {
    const config = this.localStore.getMirrorConfig();
    if (!config.enabled || !config.targetDir.trim()) {
      return { mirrored: 0 };
    }
    const docs = this.localStore.listDocuments({ includeDeleted: false });
    let mirrored = 0;
    for (const doc of docs) {
      try {
        await this.syncDocument(doc);
        mirrored++;
      } catch (error: unknown) {
        this.logger.warn('failed to mirror document to markdown', { docId: doc.id, error });
      }
    }
    return { mirrored };
  }

  private async cleanupStaleFolders(
    absRoot: string,
    shortId: string,
    activeFolderName: string,
  ): Promise<void> {
    const suffix = `-${shortId}`;
    const entries = await readdir(absRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      if (entry.name.endsWith(suffix) && entry.name !== activeFolderName) {
        const candidate = resolve(absRoot, entry.name);
        if (candidate.startsWith(absRoot)) {
          await rm(candidate, { recursive: true, force: true });
        }
      }
    }
  }
}
