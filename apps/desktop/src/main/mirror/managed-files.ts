import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { LocalStore } from '../db/local-store.js';

interface MirrorRecord {
  readonly folder: string;
  readonly slug: string;
  readonly files: Record<string, string>;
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

// Never infer ownership from a directory name, a short id or user-editable frontmatter.
async function retire(root: string, record: MirrorRecord): Promise<void> {
  const dir = join(root, record.folder);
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
}

async function removeEmpty(path: string): Promise<void> {
  await rmdir(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
  });
}

async function reserveFolder(root: string, slug: string): Promise<string> {
  try {
    await mkdir(join(root, slug));
    return slug;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const unique = slug + '-' + randomUUID();
    await mkdir(join(root, unique));
    return unique;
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
  if (
    previous &&
    (!previous.folder || /[\\/:]/.test(previous.folder) || /^\.+$/.test(previous.folder))
  ) {
    throw new Error('Invalid mirror folder');
  }
  if (deleted) {
    if (previous) await retire(root, previous);
    store.setKv(key, '');
    return null;
  }

  const reuse =
    previous?.slug === slug &&
    (await inspect(join(root, previous.folder)))?.isDirectory() &&
    (await matches(join(root, previous.folder, 'index.md'), previous.files['index.md']));
  const folder = reuse ? previous.folder : await reserveFolder(root, slug);
  const dir = join(root, folder);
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
      store.setKv(key, JSON.stringify({ folder, slug, files }));
      if (previous && previous.folder !== folder) await retire(root, previous);
    },
  };
}
