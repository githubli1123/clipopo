import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
});
