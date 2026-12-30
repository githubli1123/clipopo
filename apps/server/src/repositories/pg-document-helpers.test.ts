import { expect, it } from 'vitest';
import { mergeMediaItemWithCloudVerification as merge } from './pg-document-helpers.js';
const base = { id: 'm1', sourceUrl: 'https://example.org/poster', status: 'pending' as const };
const hash = 'a'.repeat(64);
it('keeps the remote URL state on oversized photos without accepting an unverified cloud hash', () => {
  for (const kind of ['image', 'live_photo'] as const) {
    expect(
      merge({ ...base, kind }, { mediaId: 'm1', blobHash: null, status: 'remote_only' }, new Set()),
    ).toMatchObject({ blobHash: null, status: 'remote_only' });
  }
  expect(
    merge(
      { ...base, kind: 'video' },
      { mediaId: 'm1', blobHash: hash, archiveState: 'archived' },
      new Set(),
    ),
  ).toMatchObject({ blobHash: null, status: 'remote_only', archiveState: 'metadata_only' });
});
it('preserves a failed poster or motion track when the primary file was uploaded', () => {
  for (const kind of ['video', 'live_photo'] as const) {
    expect(
      merge(
        { ...base, kind },
        { mediaId: 'm1', blobHash: hash, archiveState: 'failed' },
        new Set([hash]),
      ),
    ).toMatchObject({ blobHash: hash, status: 'local', archiveState: 'failed' });
  }
});
it('clears a Live Photo failure only after both parts have been saved', () => {
  const photo = {
    ...base,
    kind: 'live_photo' as const,
    blobHash: hash,
    status: 'local' as const,
    archiveState: 'failed' as const,
  };
  const motion = 'b'.repeat(64);
  const patch = { mediaId: photo.id, motionBlobHash: motion, archiveState: 'archived' as const };
  expect(merge(photo, patch, new Set())).toMatchObject({
    archiveState: 'failed',
    motionBlobHash: null,
  });
  expect(merge(photo, patch, new Set([motion])).archiveState).toBe('failed');
  const complete = merge(photo, patch, new Set([hash, motion]));
  expect(complete).toMatchObject({
    archiveState: 'archived',
    motionBlobHash: motion,
    blobHash: hash,
  });
  expect(
    merge(complete, { mediaId: photo.id, motionBlobHash: null }, new Set([hash])).archiveState,
  ).toBe('failed');
  expect(merge({ ...photo, blobHash: null }, patch, new Set([motion])).archiveState).toBe('failed');
});
