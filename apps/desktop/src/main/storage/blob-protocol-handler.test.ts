import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BlobHash } from '@clipopo/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalStore } from '../db/local-store.js';
import {
  BLOB_REASON_HEADER,
  extractHashFromBlobUrl,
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
      const url = `clipopo-blob://blob/${ingested.value.hash}`;

      const fullRes = await handleBlobProtocolRequest(cas, new Request(url));
      expect(fullRes.status).toBe(200);
      expect(fullRes.headers.get('accept-ranges')).toBe('bytes');
      expect(fullRes.headers.get('content-type')).toBe('video/mp4');
      expect(fullRes.headers.get('content-length')).toBe('10');
      expect(new Uint8Array(await fullRes.arrayBuffer())).toEqual(payload);

      const legacyRes = await handleBlobProtocolRequest(
        cas,
        new Request(`clipopo-blob://${ingested.value.hash}`),
      );
      expect(legacyRes.status).toBe(200);
      expect(new Uint8Array(await legacyRes.arrayBuffer())).toEqual(payload);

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
        new Request('clipopo-blob://blob/not-a-hash'),
      );
      expect(invalidHashRes.status).toBe(400);

      expect(extractHashFromBlobUrl('clipopo-blob://blob/')).toBeNull();
      expect(extractHashFromBlobUrl(`clipopo-blob://blob/extra/${ingested.value.hash}`)).toBeNull();
      expect(extractHashFromBlobUrl(`clipopo-blob://blob/${ingested.value.hash}?v=1`)).toBe(
        ingested.value.hash,
      );

      const missingRes = await handleBlobProtocolRequest(
        cas,
        new Request(`clipopo-blob://blob/${'0'.repeat(64)}`),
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
      new Request(`clipopo-blob://blob/${'a'.repeat(64)}` as `clipopo-blob://blob/${BlobHash}`),
    );
    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    if (reader) {
      await reader.read();
      await reader.cancel();
    }
    expect(returnSpy).toHaveBeenCalledTimes(1);
  });

  it('pulls missing blobs on GET via resolver, passes forceRetry on ?retry=, and sets x-clipopo-blob-reason on errors', async () => {
    const { store, cas } = createTestStore();
    try {
      const payload = new Uint8Array([42, 43, 44, 45]);
      const ingested = await cas.ingest({
        kind: 'byte_stream',
        mimeType: 'image/png',
        stream: toByteStream(payload),
      });
      if (!ingested.ok) {
        throw new Error('ingest failed');
      }
      const hash = ingested.value.hash;
      await cas.remove(hash);

      // HEAD miss must not trigger resolver
      const headResolver = { ensureLocal: vi.fn() };
      const headRes = await handleBlobProtocolRequest(
        cas,
        new Request(`clipopo-blob://blob/${hash}`, { method: 'HEAD' }),
        { resolver: headResolver },
      );
      expect(headRes.status).toBe(404);
      expect(headRes.headers.get(BLOB_REASON_HEADER)).toBe('local_not_found');
      expect(headResolver.ensureLocal).not.toHaveBeenCalled();

      // GET miss failure returns resolver status, reason header, and no-store
      const failResolver = {
        ensureLocal: vi.fn(() =>
          Promise.resolve({
            ok: false as const,
            reason: 'network_error' as const,
            retryable: true,
            status: 503 as const,
            message: 'Upstream timeout',
          }),
        ),
      };
      const failRes = await handleBlobProtocolRequest(
        cas,
        new Request(`clipopo-blob://blob/${hash}`),
        { resolver: failResolver },
      );
      expect(failRes.status).toBe(503);
      expect(failRes.headers.get(BLOB_REASON_HEADER)).toBe('network_error');
      expect(failRes.headers.get('cache-control')).toBe('no-store');
      expect(await failRes.text()).toBe('Upstream timeout');
      expect(failResolver.ensureLocal).toHaveBeenCalledWith(hash, {
        source: 'protocol',
        forceRetry: false,
      });

      // GET with ?retry=1 sets forceRetry: true and serves 200 after resolver populates CAS
      const recoverResolver = {
        ensureLocal: vi.fn(async () => {
          await cas.ingest({
            kind: 'byte_stream',
            mimeType: 'image/png',
            stream: toByteStream(payload),
          });
          return { ok: true as const, source: 'cloud' as const, deduplicated: false };
        }),
      };
      const okRes = await handleBlobProtocolRequest(
        cas,
        new Request(`clipopo-blob://blob/${hash}?retry=1`),
        { resolver: recoverResolver },
      );
      expect(okRes.status).toBe(200);
      expect(new Uint8Array(await okRes.arrayBuffer())).toEqual(payload);
      expect(recoverResolver.ensureLocal).toHaveBeenCalledWith(hash, {
        source: 'protocol',
        forceRetry: true,
      });
    } finally {
      store.close();
    }
  });
});
