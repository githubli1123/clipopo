import { rmSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ok } from '@clipopo/shared';
import { DocumentMutations } from '../document-mutations.js';
import { toByteStream } from '../storage/cas-blob-store.js';
import { CloudBlobResolver } from '../storage/cloud-blob-resolver.js';
import { createDevice, doc, hash, image, user } from '../sync/test-device.js';
import { releaseArchivedVideoFromDocument } from './release-video.js';

let device: ReturnType<typeof createDevice>;
const asset = {
  id: 'v1',
  kind: 'video' as const,
  sourceUrl: 'https://example.org/movie',
  status: 'local' as const,
  blobHash: hash,
};
const input = { docId: 'doc-1', mediaId: asset.id, expectedHash: hash };
function release(action: 'cloud' | 'local', expectedHash: string = hash) {
  const { store, cas, engine, mirror, client, logger } = device;
  const documents = new DocumentMutations(store, client, cas, engine, mirror, logger);
  return releaseArchivedVideoFromDocument(
    { localStore: store, casStore: cas, documents, logger },
    { ...input, action, expectedHash },
  );
}
beforeEach(async () => {
  device = createDevice();
  await device.cas.ingest({
    kind: 'byte_stream',
    mimeType: 'video/mp4',
    stream: toByteStream(image),
  });
  device.store.applyRemoteDocument(doc(1, { mediaManifest: [asset], assetHashes: [hash] }));
});
afterEach(() => {
  device.engine.stop();
  device.store.close();
  rmSync(device.root, { recursive: true, force: true });
});
it('evicts only cached bytes, skips background backfill and refetches on playback', async () => {
  const { store, cas, client, logger } = device;
  const resolver = new CloudBlobResolver({
    localStore: store,
    casStore: cas,
    cloudClient: client,
    logger,
  });
  expect(await release('local')).toMatchObject({ ok: true });
  expect(await cas.getBlobStat(hash)).toBeNull();
  expect(store.getCloudDocument(input.docId)?.mediaManifest[0]?.blobHash).toBe(hash);
  expect((await resolver.backfillMissingBlobs()).attempted).toBe(0);
  expect(device.requests).toEqual([]);
  expect(await resolver.ensureLocal(hash)).toMatchObject({ ok: true, source: 'cloud' });
  expect(await cas.getBlobStat(hash)).not.toBeNull();
});
it('removes a local override without touching a shared file or making a cloud request', async () => {
  const { store, cas } = device;
  store.setAuthSession(user('bob'));
  store.applyRemoteDocument(
    doc(1, { userId: 'bob', mediaManifest: [{ ...asset, blobHash: null }] }),
  );
  store.rememberLocalMedia(input.docId, asset.id, asset.sourceUrl, hash);
  store.setAuthSession(user('alice'));
  expect(await release('local')).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
  store.applyRemoteDocument(doc(2, { mediaManifest: [{ ...asset, blobHash: null }] }));
  store.rememberLocalMedia(input.docId, asset.id, asset.sourceUrl, hash);
  expect(await release('cloud')).toMatchObject({ ok: false });
  expect(await release('local')).toMatchObject({ ok: true });
  expect(store.getDocument(input.docId)?.mediaManifest[0]?.blobHash).toBeNull();
  expect(await cas.getBlobStat(hash)).not.toBeNull();
  expect(device.requests).toEqual([]);
});
it('rejects stale actions and binds cloud removal to the confirmed hash', async () => {
  const next = doc(2, { mediaManifest: [{ ...asset, blobHash: null, status: 'remote_only' }] });
  const patch = vi.spyOn(device.client, 'patchMedia').mockResolvedValue(ok({ ack: next }));
  device.commit(next);
  expect(await release('cloud', 'b'.repeat(64))).toMatchObject({ ok: false });
  expect(patch).not.toHaveBeenCalled();
  expect(await release('cloud')).toMatchObject({ ok: true });
  expect(patch.mock.calls[0]?.[2].items).toMatchObject([
    { mediaId: 'v1', blobHash: null, expectedBlobHash: hash },
  ]);
  expect(await device.cas.getBlobStat(hash)).toBeNull();
});
