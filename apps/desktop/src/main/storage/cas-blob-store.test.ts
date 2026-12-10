import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BlobHash } from '@clipopo/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalStore } from '../db/local-store.js';
import { CasBlobStore, toByteStream } from './cas-blob-store.js';

const tempDirs: string[] = [];

function createTestCas(): { store: LocalStore; cas: CasBlobStore; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'clipopo-cas-'));
  tempDirs.push(dir);
  const store = new LocalStore(join(dir, 'clipopo.db'));
  const cas = new CasBlobStore(join(dir, 'blobs'), store);
  return { store, cas, dir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('CasBlobStore', () => {
  it('ingests byte streams, deduplicates by sha256, streams ranges, and removes', async () => {
    const { store, cas } = createTestCas();
    try {
      const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);

      const first = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'image/png',
        stream: toByteStream(payload),
      });
      expect(first.ok).toBe(true);
      if (!first.ok) {
        return;
      }
      expect(first.value.byteSize).toBe(8);
      expect(first.value.mimeType).toBe('image/png');

      const second = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'image/png',
        stream: toByteStream(payload),
      });
      expect(second.ok).toBe(true);
      if (second.ok) {
        expect(second.value.hash).toBe(first.value.hash);
      }

      const hasRes = await cas.has(first.value.hash);
      expect(hasRes).toEqual({ ok: true, value: true });

      const rangeRes = await cas.openStream(first.value.hash, { start: 2, endInclusive: 5 });
      expect(rangeRes.ok).toBe(true);
      if (rangeRes.ok) {
        const chunks: number[] = [];
        for await (const c of rangeRes.value) {
          chunks.push(...c);
        }
        expect(chunks).toEqual([3, 4, 5, 6]);
      }

      const rmRes = await cas.remove(first.value.hash);
      expect(rmRes.ok).toBe(true);
      expect(await cas.has(first.value.hash)).toEqual({ ok: true, value: false });
      expect(store.getBlobMeta(first.value.hash)).toBeNull();
    } finally {
      store.close();
    }
  });

  it('ingests from file_path and rejects invalid hash lookups', async () => {
    const { store, cas, dir } = createTestCas();
    try {
      const filePath = join(dir, 'sample.webp');
      writeFileSync(filePath, Buffer.from('webp-demo-content'));

      const res = await cas.ingest({ kind: 'file_path', path: filePath });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value.mimeType).toBe('image/webp');
        const read = await cas.readBytes(res.value.hash);
        expect(Buffer.from(read?.data ?? []).toString()).toBe('webp-demo-content');
      }

      const badHas = await cas.has('bad-hash' as BlobHash);
      expect(badHas.ok).toBe(false);
    } finally {
      store.close();
    }
  });

  it('closes file handles and cleans up tmp files when stream ingest fails mid-way', async () => {
    const { store, cas, dir } = createTestCas();
    try {
      async function* failingStream(): AsyncIterable<Uint8Array> {
        await Promise.resolve();
        yield new Uint8Array([1, 2, 3]);
        throw new Error('stream aborted');
      }

      const res = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'image/png',
        stream: failingStream(),
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('STORAGE_IO_ERROR');
      }

      const entries = readdirSync(join(dir, 'blobs'));
      expect(entries.filter((name) => name.startsWith('.tmp-'))).toEqual([]);
    } finally {
      store.close();
    }
  });

  it('handles concurrent identical blob ingests without race failure or leftover tmp files', async () => {
    const { store, cas, dir } = createTestCas();
    try {
      const payload = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80]);
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          cas.ingest({
            kind: 'byte_stream',
            mimeType: 'image/png',
            stream: toByteStream(payload),
          }),
        ),
      );

      const hashes = new Set<string>();
      for (const res of results) {
        expect(res.ok).toBe(true);
        if (res.ok) {
          hashes.add(res.value.hash);
        }
      }
      expect(hashes.size).toBe(1);

      const [onlyHash] = [...hashes];
      expect(onlyHash).toBeDefined();
      if (onlyHash) {
        const read = await cas.readBytes(onlyHash);
        expect(read?.data).toEqual(payload);
      }

      const entries = readdirSync(join(dir, 'blobs'));
      expect(entries.filter((name) => name.startsWith('.tmp-'))).toEqual([]);
    } finally {
      store.close();
    }
  });
});
