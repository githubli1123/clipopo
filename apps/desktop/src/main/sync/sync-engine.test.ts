import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ok, type SyncPullResponse } from '@clipopo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDevice, doc, user, hash, image } from './test-device.js';

describe('SyncEngine reads back cloud writes into SQLite, local assets and the Markdown mirror', () => {
  let device: ReturnType<typeof createDevice>;
  beforeEach(() => {
    device = createDevice();
  });
  afterEach(() => {
    device.engine.stop();
    device.store.close();
    rmSync(device.root, { recursive: true, force: true });
  });

  it('pulls intervening changes without jumping the account cursor to a single acknowledgement', async () => {
    const { engine, store, commit, requests } = device;
    const first = doc(1, { id: 'other' });
    const saved = doc(2);
    commit(first);
    commit(saved);
    commit(doc(3, { title: 'Newer', hasPreviousSnapshot: true }));
    expect(await engine.refreshAfterWrite(user('alice'), saved)).toMatchObject({
      title: 'Newer',
      baseVersion: 3,
      syncSeq: 3,
      hasPreviousSnapshot: true,
    });
    expect(store.getDocument(first.id)?.syncSeq).toBe(1);
    expect(store.getSyncCursor()).toBe(3);
    expect(requests).toContain('GET /v1/sync/pull?cursor=0&limit=100');
    await expect(engine.refreshAfterWrite(user('alice'), saved)).resolves.toMatchObject({
      syncSeq: 3,
    });
    expect(store.listDocuments()).toHaveLength(2);
  });

  it('waits for the next pull when a poll was already reading a previous version', async () => {
    const { engine, client, store, commit } = device;
    const reading = Promise.withResolvers<void>();
    const read = Promise.withResolvers<ReturnType<typeof ok<SyncPullResponse>>>();
    const pull = vi.spyOn(client, 'pullSync').mockImplementationOnce(() => {
      reading.resolve();
      return read.promise;
    });
    const poll = engine.syncNow('poll');
    await reading.promise;
    const ack = doc(2, { contentMd: 'fresh' });
    commit(ack);
    const fresh = engine.refreshAfterWrite(user('alice'), ack);
    expect(pull).toHaveBeenCalledOnce();
    read.resolve(ok({ docs: [doc(1)], nextCursor: 1, hasMore: false }));
    await poll;
    await expect(fresh).resolves.toMatchObject({ syncSeq: 2, contentMd: 'fresh' });
    expect(store.getSyncCursor()).toBe(2);
    expect(pull).toHaveBeenCalledTimes(2);
  });

  it('does not invent a successful cache update while offline or when the acknowledged version is absent', async () => {
    const { engine, store, commit, client } = device;
    commit(doc(1));
    await engine.syncNow('poll');
    vi.spyOn(client, 'pullSync').mockRejectedValueOnce(new Error('offline'));
    await expect(engine.refreshAfterWrite(user('alice'), doc(2))).rejects.toThrow('offline');
    expect(store.getSyncCursor()).toBe(1);
    await expect(engine.refreshAfterWrite(user('alice'), doc(2))).rejects.toMatchObject({
      code: 'STORAGE_IO_ERROR',
    });
    expect(store.getDocument('doc-1')?.baseVersion).toBe(1);
    commit(doc(2));
    expect(await engine.syncNow('manual')).toEqual({ status: 'ok', pulled: 1 });
    expect(store.getDocument('doc-1')?.syncSeq).toBe(2);
  });

  it('refreshes and removes managed files after a move, delete, then restore', async () => {
    const { engine, targetDir, store, commit } = device;
    commit(doc(1));
    await engine.syncNow('poll');
    const base = join(targetDir, 'Test-doc-1', 'index.md');
    expect(readFileSync(base, 'utf8')).toContain('server body');
    const moved = doc(2, { folderPath: 'a/b/c' });
    commit(moved);
    await engine.refreshAfterWrite(user('alice'), moved);
    const nested = join(targetDir, 'a/b/c', 'Test-doc-1', 'index.md');
    expect(existsSync(base)).toBe(false);
    expect(readFileSync(nested, 'utf8')).toContain('server body');
    const deletedAt = new Date().toISOString();
    commit(doc(3, { folderPath: 'a/b/c', deletedAt }));
    await engine.syncNow('pull');
    expect(existsSync(nested)).toBe(false);
    expect(store.listDocumentSummaries()).toEqual([]);
    expect(store.listDocumentSummaries({ deletedOnly: true })).toMatchObject([
      { id: 'doc-1', deletedAt },
    ]);
    commit(doc(4, { folderPath: 'a/b/c' }));
    await engine.refreshAfterWrite(user('alice'), doc(4));
    expect(existsSync(nested)).toBe(true);
    expect(store.listDocumentSummaries({ deletedOnly: true })).toEqual([]);
  });

  it('updates the mirror after recovering a missing image even if the document itself was cached from a conflict', async () => {
    const { engine, cas, targetDir, store, commit, requests } = device;
    const article = doc(1, { contentMd: `![pic](blob://${hash})`, assetHashes: [hash] });
    store.applyRemoteDocument(article);
    commit(article);
    expect(await engine.syncNow('poll')).toEqual({ status: 'ok', pulled: 0 });
    const path = join(targetDir, 'Test-doc-1', 'assets', hash.slice(0, 12) + '.png');
    expect(new Uint8Array(readFileSync(path))).toEqual(image);
    await cas.remove(hash);
    expect(await cas.readBytes(hash)).toBeNull();
    await engine.syncNow('poll');
    expect(await cas.readBytes(hash)).toEqual({ data: image, mimeType: 'image/png' });
    expect(requests.filter((path) => path === `GET /v1/blobs/${hash}`)).toHaveLength(2);
  });

  it('does not upload legacy rows on login, polling or manual refresh', async () => {
    const { engine, store, requests } = device;
    store.createDocument({
      kind: 'note',
      title: 'Private',
      contentMd: 'Never upload',
      syncPolicy: 'local_only',
    });
    store.createDocument({
      kind: 'note',
      title: 'Pending',
      contentMd: 'Legacy draft',
      syncPolicy: 'cloud_sync',
    });
    await engine.syncNow('login');
    await engine.syncNow('poll');
    await engine.syncNow('manual');
    expect(requests).toHaveLength(4);
    expect(requests.every((path) => path.startsWith('GET '))).toBe(true);
  });

  it('clears the previous account’s sync status immediately on switch', async () => {
    const { engine, store } = device;
    await engine.syncNow('poll');
    expect(engine.getStatus().lastSyncedAt).not.toBeNull();
    store.setAuthSession(user('bob'));
    expect(engine.getStatus()).toEqual({
      state: 'idle',
      lastSyncedAt: null,
      lastError: null,
      lastErrorCode: null,
    });
  });

  it('rejects stale callbacks when another account takes over the device', async () => {
    const { engine, store, commit, mirror, requests } = device;
    commit(doc(1));
    vi.spyOn(mirror, 'syncDocument').mockImplementationOnce(() => {
      store.setAuthSession(user('bob'));
      store.setSyncCursor(80);
      return Promise.resolve();
    });
    await expect(engine.refreshAfterWrite(user('alice'), doc(1))).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(store.getSyncCursor()).toBe(80);
    expect(store.getDocument('doc-1')).toBeNull();
    requests.length = 0;
    await expect(engine.refreshAfterWrite(user('alice'), doc(1))).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(requests).toEqual([]);
  });

  it('does not advance a partial page when a cache write fails, then retries only the missing document', async () => {
    const { engine, store, commit, mirror } = device;
    commit(doc(1, { id: 'first' }));
    commit(doc(2));
    const sync = vi.spyOn(mirror, 'syncDocument');
    const db = store.getDatabase();
    db.exec(`CREATE TEMP TRIGGER fail_remote BEFORE INSERT ON documents
      WHEN NEW.id = 'doc-1' BEGIN SELECT RAISE(ABORT, 'write failed'); END`);
    expect(await engine.syncNow('manual')).toMatchObject({ status: 'error', pulled: 1 });
    expect(store.getSyncCursor()).toBe(0);
    db.exec('DROP TRIGGER fail_remote');
    expect(await engine.syncNow('manual')).toEqual({ status: 'ok', pulled: 1 });
    expect(store.getSyncCursor()).toBe(2);
    expect(sync).toHaveBeenCalledTimes(2);
    expect(store.listDocuments()).toHaveLength(2);
  });

  it('saves the committed document and cursor even when the mirror is unavailable', async () => {
    const { engine, store, commit, targetDir } = device;
    writeFileSync(targetDir, 'user file');
    commit(doc(1));
    await expect(engine.refreshAfterWrite(user('alice'), doc(1))).resolves.toMatchObject({
      syncSeq: 1,
    });
    expect(store.getSyncCursor()).toBe(1);
    expect(readFileSync(targetDir, 'utf8')).toBe('user file');
    expect(await engine.syncNow('poll')).toEqual({ status: 'ok', pulled: 0 });
  });
});
