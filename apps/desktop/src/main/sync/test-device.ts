import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import { type BlobHash, type CloudDocument } from '@clipopo/shared';
import { vi } from 'vitest';
import { TestLocalStore } from '../db/test-local-store.js';
import type { DesktopAuthSession } from '../db/types.js';
import { MdMirrorService } from '../mirror/md-mirror.js';
import { CasBlobStore } from '../storage/cas-blob-store.js';
import { CloudBlobResolver } from '../storage/cloud-blob-resolver.js';
import { CloudApiClient } from './cloud-client.js';
import { SyncEngine } from './sync-engine.js';

const date = '2026-12-10T00:00:00.000Z';
export const image = new Uint8Array([137, 80, 78, 71, 42, 99]);
export const hash = createHash('sha256').update(image).digest('hex') as BlobHash;

export function user(id: string): DesktopAuthSession {
  return {
    serverUrl: 'https://sync.example.com',
    accessToken: id,
    user: { id, email: id + '@example.com', createdAt: date },
    device: {
      id: 'laptop',
      userId: id,
      name: 'Laptop',
      platform: 'desktop_mac',
      lastSeenAt: date,
      createdAt: date,
    },
  };
}

export function doc(syncSeq: number, patch: Partial<CloudDocument> = {}): CloudDocument {
  return {
    id: 'doc-1',
    userId: 'alice',
    title: 'Test',
    kind: 'note',
    contentMd: 'server body',
    author: null,
    sourceUrl: null,
    publishedAt: null,
    clipRule: null,
    wordCount: 10,
    tags: [],
    assetHashes: [],
    version: syncSeq,
    syncSeq,
    createdAt: date,
    updatedAt: date,
    deletedAt: null,
    ...patch,
  };
}

export function createDevice() {
  const root = mkdtempSync(join(tmpdir(), 'clipopo-pull-'));
  const targetDir = join(root, 'mirror');
  const logger: LoggerPort = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: () => logger,
  };
  const store = new TestLocalStore(join(root, 'clipopo.db'));
  store.setAuthSession(user('alice'));
  store.setMirrorConfig({ enabled: true, targetDir });
  const cas = new CasBlobStore(join(root, 'blobs'), store);
  const mirror = new MdMirrorService(store, cas, logger);
  const documents = new Map<string, CloudDocument>();
  const requests: string[] = [];
  const client = new CloudApiClient((input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const userId = new Headers(init?.headers).get('authorization')?.slice('Bearer '.length);
    requests.push(`${init?.method} ${url.pathname}${url.search}`);
    const response = (value: unknown) =>
      Promise.resolve(Response.json({ ok: true, traceId: 'mock', value }));
    if (url.pathname === '/v1/clip/site-specs')
      return response({ version: 'v1', specs: [], count: 0 });
    if (url.pathname === '/v1/sync/pull') {
      const cursor = Number(url.searchParams.get('cursor'));
      const docs = [...documents.values()]
        .filter((d) => d.userId === userId && d.syncSeq > cursor)
        .sort((a, b) => a.syncSeq - b.syncSeq);
      return response({ docs, nextCursor: docs.at(-1)?.syncSeq ?? cursor, hasMore: false });
    }
    if (url.pathname === `/v1/blobs/${hash}`) {
      return Promise.resolve(new Response(image, { headers: { 'content-type': 'image/png' } }));
    }
    throw new Error('Unexpected request: ' + url.pathname);
  });
  const blobResolver = new CloudBlobResolver({
    localStore: store,
    casStore: cas,
    cloudClient: client,
    logger,
  });
  const engine = new SyncEngine(store, cas, mirror, client, logger, { blobResolver });
  return {
    logger,
    root,
    targetDir,
    store,
    cas,
    mirror,
    client,
    engine,
    requests,
    commit: (value: CloudDocument) => documents.set(value.id, value),
  };
}
