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
