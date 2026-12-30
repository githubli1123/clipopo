import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toByteStream } from '../storage/cas-blob-store.js';
import { createDevice, image, hash, user } from '../sync/test-device.js';
import { importMarkdownFiles } from './markdown-import.js';
import { createLegacyBackup } from './legacy-backup.js';

describe('Confirmed legacy Markdown backup', () => {
  let device: ReturnType<typeof createDevice>;
  let legacy: ReturnType<typeof createLegacyBackup>;
  const id = 'old',
    title = 'Legacy';
  beforeEach(async () => {
    device = createDevice();
    const { store, cas } = device;
    legacy = createLegacyBackup(store, cas);
    store.createDocument({
      id,
      title,
      kind: 'note',
      contentMd: '![pic](blob://' + hash + ')',
      syncPolicy: 'local_only',
    });
    await cas.ingest({ kind: 'byte_stream', mimeType: 'image/png', stream: toByteStream(image) });
  });
  afterEach(() => {
    device.store.close();
    rmSync(device.root, { recursive: true, force: true });
  });
  function confirmation() {
    return { verifiedTargetDir: device.targetDir, exportedDocIds: [id] };
  }
  it('refuses an unverified directory, mismatched IDs, an edited file and an account change', async () => {
    await expect(legacy.clear(confirmation())).rejects.toThrow('重新导出');
    await legacy.backup(device.targetDir);
    await expect(legacy.clear({ ...confirmation(), exportedDocIds: ['wrong'] })).rejects.toThrow(
      '重新导出',
    );
    writeFileSync(join(device.targetDir, 'Legacy-old', 'index.md'), 'changed');
    await expect(legacy.clear(confirmation())).rejects.toThrow('重新导出');
    await legacy.backup(device.targetDir);
    device.store.setAuthSession(user('bob'));
    device.store.setAuthSession(user('alice'));
    await expect(legacy.clear(confirmation())).rejects.toThrow('重新导出');
    expect(device.store.getDocument(id)).toBeTruthy();
  });
  it('does not use a Markdown file to upload an old private attachment by hash', async () => {
    const path = join(device.root, 'external.md');
    writeFileSync(path, '![private](blob://' + hash + ')');
    const result = await importMarkdownFiles({
      filePaths: [path],
      casStore: device.cas,
      createDocument: () => {
        throw new Error('must not write');
      },
    });
    expect(result.importedCount).toBe(0);
    expect(result.errors[0]?.message).toContain('应用内部附件');
  });
  it('refuses missing media before or after export', async () => {
    await legacy.backup(device.targetDir);
    rmSync(join(device.targetDir, 'Legacy-old', 'assets'), { recursive: true });
    await expect(legacy.clear(confirmation())).rejects.toThrow('重新导出');
    await device.cas.remove(hash);
    await expect(legacy.backup(device.targetDir)).rejects.toThrow('缺少本地附件');
    expect(device.store.getDocument(id)).toBeTruthy();
  });
  it('reclaims only the exported media and leaves an unrelated draft attachment alone', async () => {
    const draft = await device.cas.ingest({
      kind: 'byte_stream',
      mimeType: 'image/png',
      stream: toByteStream(new Uint8Array([...image, 1])),
    });
    if (!draft.ok) throw new Error('ingest failed');
    await legacy.backup(device.targetDir);
    await expect(legacy.clear(confirmation())).resolves.toEqual({
      deletedDocCount: 1,
      freedBlobCount: 1,
      freedBytes: image.length,
    });
    expect(await device.cas.has(draft.value.hash)).toEqual({ ok: true, value: true });
    await expect(legacy.clear(confirmation())).rejects.toThrow('重新导出');
  });
});
