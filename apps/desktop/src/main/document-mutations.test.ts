import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_CLOUD_BLOB_BYTES, ok, type SyncPushResponse } from '@clipopo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentMutations } from './document-mutations.js';
import { toByteStream } from './storage/cas-blob-store.js';
import { createDevice, doc, user, hash, image } from './sync/test-device.js';

const noWrites: SyncPushResponse = { synced: [], rejected: [], conflicts: [] };

describe('Desktop document writes', () => {
  let device: ReturnType<typeof createDevice>;
  let writer: DocumentMutations;
  beforeEach(() => {
    device = createDevice();
    const { store, client, cas, engine, mirror, logger } = device;
    writer = new DocumentMutations(store, client, cas, engine, mirror, logger);
    store.applyRemoteDocument(doc(1));
  });
  afterEach(() => {
    device.engine.stop();
    device.store.close();
    rmSync(device.root, { recursive: true, force: true });
  });

  it('keeps the cache and mirror untouched after failed writes and rejects logged-out writes', async () => {
    const push = vi.spyOn(device.client, 'pushSync').mockRejectedValue(new Error('offline'));
    await expect(writer.saveBody('doc-1', { contentMd: 'draft', baseVersion: 1 })).rejects.toThrow(
      'offline',
    );
    await expect(writer.createNote({ title: 'new', contentMd: 'draft', tags: [] })).rejects.toThrow(
      'offline',
    );
    expect(device.store.listDocuments()).toMatchObject([{ contentMd: 'server body', syncSeq: 1 }]);
    expect(existsSync(join(device.targetDir, 'Test-doc-1', 'index.md'))).toBe(false);
    device.store.setAuthSession(null);
    await expect(writer.createNote({ title: 'new', contentMd: 'draft', tags: [] })).rejects.toThrow(
      '请先登录',
    );
    expect(push).toHaveBeenCalledTimes(2);
  });

  it('shows the newer body without creating a copy, and overwrites only the confirmed version', async () => {
    const remote = doc(2, { contentMd: 'remote', folderPath: 'work' });
    const push = vi.spyOn(device.client, 'pushSync').mockResolvedValueOnce(
      ok({
        ...noWrites,
        conflicts: [{ id: remote.id, reason: 'VERSION_MISMATCH', serverDoc: remote }],
      }),
    );
    const conflict = await writer.saveBody('doc-1', { baseVersion: 1, contentMd: 'draft' });
    expect(conflict).toMatchObject({ conflict: { contentMd: 'remote', baseVersion: 2 } });
    expect(device.store.getSyncCursor()).toBe(0);
    expect(device.store.listDocuments()).toHaveLength(1);
    const path = join(device.targetDir, 'work', 'Test-doc-1', 'index.md');
    expect(readFileSync(path, 'utf8')).toContain('remote');
    const committed = doc(3, { folderPath: 'work', contentMd: 'draft', hasPreviousSnapshot: true });
    device.commit(committed);
    push.mockResolvedValueOnce(ok({ ...noWrites, synced: [committed] }));
    await expect(
      writer.saveBody('doc-1', { baseVersion: 2, forceOverwrite: true, contentMd: 'draft' }),
    ).resolves.toMatchObject({ syncSeq: 3, hasPreviousSnapshot: true });
    expect(push.mock.calls[1]?.[1].docs).toMatchObject([
      { baseVersion: 2, forceOverwrite: true, folderPath: 'work' },
    ]);
    expect(readFileSync(path, 'utf8')).toContain('draft');
  });

  it('asks for a snapshot on video replacement and still rejects an unseen revision', async () => {
    const original = doc(2, { kind: 'video_note', contentMd: 'handwritten' });
    device.store.applyRemoteDocument(original);
    const remote = doc(3, { ...original, version: 3, syncSeq: 3, contentMd: 'another edit' });
    const push = vi.spyOn(device.client, 'pushSync').mockResolvedValue(
      ok({
        ...noWrites,
        conflicts: [{ id: original.id, reason: 'VERSION_MISMATCH', serverDoc: remote }],
      }),
    );
    await expect(
      writer.update(original.id, () => ({ contentMd: 'regenerated' })),
    ).rejects.toThrow();
    expect(push.mock.calls[0]?.[1].docs).toMatchObject([{ baseVersion: 2, forceOverwrite: true }]);
    expect(device.store.getDocument(original.id)?.contentMd).toBe('another edit');
  });

  it('does not adopt an unseen third edit as the base version of the open draft', async () => {
    vi.spyOn(device.client, 'pushSync').mockResolvedValue(ok({ ...noWrites, synced: [doc(2)] }));
    device.commit(doc(3, { contentMd: 'other device' }));
    await expect(
      writer.saveBody('doc-1', { baseVersion: 1, contentMd: 'mine' }),
    ).resolves.toMatchObject({ conflict: { contentMd: 'other device', baseVersion: 3 } });
  });

  it('does not write into the next account if the session changes during a request', async () => {
    vi.spyOn(device.client, 'pushSync').mockImplementation(() => {
      device.store.setAuthSession(user('bob'));
      return Promise.resolve(ok({ ...noWrites, synced: [doc(2)] }));
    });
    await expect(
      writer.saveBody('doc-1', { baseVersion: 1, contentMd: 'private' }),
    ).rejects.toThrow();
    expect(device.store.listDocuments()).toEqual([]);
    expect(device.requests).toEqual([]);
  });

  it('sends just the folder change and reads back the server body and tags', async () => {
    const remote = doc(2, { contentMd: 'new', folderPath: null, tags: ['keep'] });
    const patch = vi.spyOn(device.client, 'patchMetadata').mockResolvedValue(ok({ ack: remote }));
    device.commit(remote);
    const saved = await writer.changeMetadata(remote.id, { folderPath: null });
    expect(patch.mock.calls[0]?.[2]).toEqual({ folderPath: null });
    expect(saved).toMatchObject({ folderPath: null, tags: ['keep'], contentMd: 'new' });
  });

  it('uploads the poster before patching, keeps a large video on this computer and never sends its hash on a later edit', async () => {
    const { cas, store, client, commit } = device;
    const video = {
      id: 'm1',
      kind: 'video' as const,
      sourceUrl: 'https://example.org/clip.mp4',
      status: 'remote_only' as const,
      blobHash: null,
    };
    store.applyRemoteDocument(doc(2, { mediaManifest: [video] }));
    const ingest = await cas.ingest({
      kind: 'byte_stream',
      mimeType: 'image/png',
      stream: toByteStream(image),
    });
    expect(ingest.ok).toBe(true);
    const movie = 'b'.repeat(64);
    vi.spyOn(cas, 'getBlobSize').mockImplementation((h) =>
      Promise.resolve(h === movie ? MAX_CLOUD_BLOB_BYTES + 1 : image.length),
    );
    const check = vi
      .spyOn(client, 'checkBlobs')
      .mockResolvedValueOnce(ok({ missing: [hash], existing: [] }))
      .mockResolvedValue(ok({ missing: [], existing: [hash] }));
    const upload = vi.spyOn(client, 'uploadBlob').mockResolvedValue(ok(undefined));
    const remote = doc(3, {
      assetHashes: [hash],
      mediaManifest: [{ ...video, posterBlobHash: hash }],
    });
    const patch = vi.spyOn(client, 'patchMedia').mockResolvedValue(ok({ ack: remote }));
    commit(remote);
    const saved = await writer.update('doc-1', () => ({
      mediaManifest: [{ ...video, status: 'local', blobHash: movie, posterBlobHash: hash }],
    }));
    expect(upload).toHaveBeenCalledBefore(patch);
    expect(check.mock.calls[0]?.[1]).toEqual([hash]);
    expect(patch.mock.calls[0]?.[2]).toEqual({
      items: [{ mediaId: 'm1', posterBlobHash: hash, archiveState: 'metadata_only' }],
    });
    expect(saved?.mediaManifest[0]?.blobHash).toBe(movie);
    expect(store.getCloudDocument('doc-1')?.mediaManifest[0]?.blobHash).toBeNull();
    const next = { ...remote, version: 4, syncSeq: 4, contentMd: 'edited' };
    const push = vi
      .spyOn(client, 'pushSync')
      .mockResolvedValue(ok({ ...noWrites, synced: [next] }));
    commit(next);
    await writer.saveBody('doc-1', { baseVersion: 3, contentMd: 'edited' });
    expect(JSON.stringify(push.mock.calls[0]?.[1])).not.toContain(movie);
    expect(store.getDocument('doc-1')?.mediaManifest[0]?.blobHash).toBe(movie);
  });
});
