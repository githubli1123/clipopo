import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { LocalStore } from '../db/local-store.js';

interface MirrorRecord {
  readonly folder: string;
  readonly slug: string;
  readonly files: Record<string, string>;
}

function assertValidMirrorRelPath(root: string, relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const segments = normalized.split('/');
  if (segments.length < 1 || segments.length > 4) {
    throw new Error('Invalid mirror folder');
  }
  for (const seg of segments) {
    if (
      !seg ||
      seg === '.' ||
      seg === '..' ||
      seg.endsWith('.') ||
      /[\p{Cc}\\:*?"<>|]/u.test(seg)
    ) {
      throw new Error('Invalid mirror folder');
    }
  }
  const absRoot = resolve(root);
  const absTarget = resolve(absRoot, ...segments);
  if (!absTarget.startsWith(absRoot + sep)) {
    throw new Error('Invalid mirror folder');
  }
  return segments.join('/');
}

async function inspect(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

async function matches(path: string, expected: string | undefined): Promise<boolean> {
  if (!expected || !(await inspect(path))?.isFile()) return false;
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex') === expected;
}

async function removeEmpty(path: string): Promise<void> {
  await rmdir(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST' && error.code !== 'ENOENT') {
      throw error;
    }
  });
}

async function pruneEmptyParents(root: string, leafDir: string): Promise<void> {
  const absRoot = resolve(root);
  let cur = dirname(resolve(leafDir));
  for (let depth = 0; depth < 3; depth += 1) {
    if (cur === absRoot || !cur.startsWith(absRoot + sep)) {
      break;
    }
    await removeEmpty(cur);
    cur = dirname(cur);
  }
}

// Never infer ownership from a directory name, a short id or user-editable frontmatter.
async function retire(root: string, record: MirrorRecord): Promise<void> {
  const rel = assertValidMirrorRelPath(root, record.folder);
  const dir = join(root, ...rel.split('/'));
  if (!(await inspect(dir))?.isDirectory()) return;
  const index = join(dir, 'index.md');
  if (!(await matches(index, record.files['index.md']))) return;
  const assets = join(dir, 'assets');
  if ((await inspect(assets))?.isDirectory()) {
    for (const [name, digest] of Object.entries(record.files)) {
      if (!/^assets\/[a-f0-9]{12}\.[a-z0-9]+$/.test(name)) continue;
      const path = join(dir, name);
      if (await matches(path, digest)) await unlink(path);
    }
    await removeEmpty(assets);
  }
  await unlink(index);
  await removeEmpty(dir);
  await pruneEmptyParents(root, dir);
}

async function reserveFolder(root: string, desiredRelPath: string): Promise<string> {
  const rel = assertValidMirrorRelPath(root, desiredRelPath);
  const absPath = join(root, ...rel.split('/'));
  await mkdir(dirname(absPath), { recursive: true });
  try {
    await mkdir(absPath);
    return rel;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const uniqueRel = `${rel}-${randomUUID()}`;
    await mkdir(join(root, ...uniqueRel.split('/')));
    return uniqueRel;
  }
}

export async function openMirror(
  store: LocalStore,
  root: string,
  key: string,
  slug: string,
  deleted: boolean,
) {
  const raw = store.getKv(key);
  const previous = raw ? (JSON.parse(raw) as MirrorRecord) : null;
  if (previous) {
    assertValidMirrorRelPath(root, previous.folder);
  }
  if (deleted) {
    if (previous) await retire(root, previous);
    store.setKv(key, '');
    return null;
  }

  const desiredRel = assertValidMirrorRelPath(root, slug);
  const prevDir = previous ? join(root, ...previous.folder.split('/')) : null;
  const reuse =
    previous?.slug === desiredRel &&
    prevDir !== null &&
    (await inspect(prevDir))?.isDirectory() &&
    (await matches(join(prevDir, 'index.md'), previous.files['index.md']));
  const folder = reuse ? previous.folder : await reserveFolder(root, desiredRel);
  const dir = join(root, ...folder.split('/'));
  const assets = join(dir, 'assets');
  if (!(await inspect(assets))) await mkdir(assets);
  if (!(await inspect(assets))?.isDirectory()) throw new Error('Unsafe mirror assets directory');
  const files: Record<string, string> = reuse ? { ...previous.files } : {};
  return {
    async asset(name: string, data: Uint8Array, hash: string) {
      const path = join(dir, name);
      if (await inspect(path)) {
        if (!(await matches(path, hash))) throw new Error('Mirror asset has been modified');
        return;
      }
      await writeFile(path, data, { flag: 'wx' });
      files[name] = hash;
    },
    async commit(markdown: string) {
      const index = join(dir, 'index.md');
      if (
        !(await inspect(dir))?.isDirectory() ||
        (reuse ? !(await matches(index, files['index.md'])) : await inspect(index))
      ) {
        throw new Error('Mirror changed during export');
      }
      const tmp = join(dir, '.tmp-' + randomUUID());
      await writeFile(tmp, markdown, { flag: 'wx' });
      await rename(tmp, index);
      files['index.md'] = createHash('sha256').update(markdown).digest('hex');
      store.setKv(key, JSON.stringify({ folder, slug: desiredRel, files }));
      if (previous && previous.folder !== folder) await retire(root, previous);
    },
  };
}
