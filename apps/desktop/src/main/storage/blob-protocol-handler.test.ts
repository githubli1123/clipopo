import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BlobHash } from '@clipopo/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalStore } from '../db/local-store.js';
import {
  handleBlobProtocolRequest,
  parseByteRange,
  type BlobProtocolStore,
} from './blob-protocol-handler.js';
import { CasBlobStore, toByteStream } from './cas-blob-store.js';

const tempDirs: string[] = [];

function createTestStore(): { store: LocalStore; cas: CasBlobStore } {
  const dir = mkdtempSync(join(tmpdir(), 'clipopo-proto-'));
  tempDirs.push(dir);
  const store = new LocalStore(join(dir, 'clipopo.db'));
  const cas = new CasBlobStore(join(dir, 'blobs'), store);
  return { store, cas };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('blob-protocol-handler', () => {
  it('parses valid, suffix, clamped, and unsatisfiable byte ranges', () => {
    expect(parseByteRange('bytes=0-3', 10)).toEqual({
      kind: 'range',
      start: 0,
      endInclusive: 3,
    });
    expect(parseByteRange('bytes=4-', 10)).toEqual({
      kind: 'range',
      start: 4,
      endInclusive: 9,
    });
    expect(parseByteRange('bytes=-3', 10)).toEqual({
      kind: 'range',
      start: 7,
      endInclusive: 9,
    });
    expect(parseByteRange('bytes=0-999', 10)).toEqual({
      kind: 'range',
      start: 0,
      endInclusive: 9,
    });
    expect(parseByteRange('bytes=10-12', 10)).toEqual({ kind: 'unsatisfiable' });
    expect(parseByteRange('bytes=-0', 10)).toEqual({ kind: 'unsatisfiable' });
    expect(parseByteRange('bytes=0-1, 3-4', 10)).toEqual({ kind: 'ignored' });
  });

  it('serves 200 full stream, HEAD, 206 partial ranges, 416, 400, and 404 from CAS', async () => {
    const { store, cas } = createTestStore();
    try {
      const payload = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
      const ingested = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'video/mp4',
        stream: toByteStream(payload),
      });
      if (!ingested.ok) {
        throw new Error('ingest failed');
      }
      const url = `clipopo-blob://${ingested.value.hash}`;

      const fullRes = await handleBlobProtocolRequest(cas, new Request(url));
      expect(fullRes.status).toBe(200);
      expect(fullRes.headers.get('accept-ranges')).toBe('bytes');
      expect(fullRes.headers.get('content-type')).toBe('video/mp4');
      expect(fullRes.headers.get('content-length')).toBe('10');
      expect(new Uint8Array(await fullRes.arrayBuffer())).toEqual(payload);

      const headRes = await handleBlobProtocolRequest(cas, new Request(url, { method: 'HEAD' }));
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get('content-length')).toBe('10');

      const partRes = await handleBlobProtocolRequest(
        cas,
        new Request(url, { headers: { range: 'bytes=2-5' } }),
      );
      expect(partRes.status).toBe(206);
      expect(partRes.headers.get('content-range')).toBe('bytes 2-5/10');
      expect(partRes.headers.get('content-length')).toBe('4');
      expect(new Uint8Array(await partRes.arrayBuffer())).toEqual(new Uint8Array([2, 3, 4, 5]));

      const suffixRes = await handleBlobProtocolRequest(
        cas,
        new Request(url, { headers: { range: 'bytes=-3' } }),
      );
      expect(suffixRes.status).toBe(206);
      expect(suffixRes.headers.get('content-range')).toBe('bytes 7-9/10');
      expect(new Uint8Array(await suffixRes.arrayBuffer())).toEqual(new Uint8Array([7, 8, 9]));

      const badRangeRes = await handleBlobProtocolRequest(
        cas,
        new Request(url, { headers: { range: 'bytes=99-120' } }),
      );
      expect(badRangeRes.status).toBe(416);
      expect(badRangeRes.headers.get('content-range')).toBe('bytes */10');

      const invalidHashRes = await handleBlobProtocolRequest(
        cas,
        new Request('clipopo-blob://not-a-hash'),
      );
      expect(invalidHashRes.status).toBe(400);

      const missingRes = await handleBlobProtocolRequest(
        cas,
        new Request(`clipopo-blob://${'0'.repeat(64)}`),
      );
      expect(missingRes.status).toBe(404);
    } finally {
      store.close();
    }
  });

  it('closes underlying async iterator when response stream is cancelled', async () => {
    const returnSpy = vi.fn(() => Promise.resolve({ done: true as const, value: undefined }));
    const mockStore: BlobProtocolStore = {
      getBlobStat: () => Promise.resolve({ byteSize: 8, mimeType: 'video/mp4' }),
      openStream: () =>
        Promise.resolve({
          ok: true,
          value: {
            [Symbol.asyncIterator]() {
              return {
                next: () =>
                  Promise.resolve({ done: false as const, value: new Uint8Array([1, 2]) }),
                return: returnSpy,
              };
            },
          },
        }),
    };

    const res = await handleBlobProtocolRequest(
      mockStore,
      new Request(`clipopo-blob://${'a'.repeat(64)}` as `clipopo-blob://${BlobHash}`),
    );
    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    if (reader) {
      await reader.read();
      await reader.cancel();
    }
    expect(returnSpy).toHaveBeenCalledTimes(1);
  });
});
