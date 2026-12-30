import { MAX_CLOUD_BLOB_BYTES, VideoClipSettingsSchema, type MediaAsset } from '@clipopo/shared';
import { expect, it, vi } from 'vitest';
import { hash } from '../sync/test-device.js';
import { archiveMediaAssets, type FetchAsset } from './media-archiver.js';

const url = 'https://example.org/page';
const still = url + '/still';
const movie = url + '/movie';
const settings = VideoClipSettingsSchema.parse({});

it('keeps oversized video and Live Photo motion local and shares the 25 MiB cover', async () => {
  const fetchAsset = vi.fn<FetchAsset>();
  fetchAsset
    .mockResolvedValueOnce({ hash, byteSize: MAX_CLOUD_BLOB_BYTES, mimeType: 'image/png' })
    .mockResolvedValueOnce({ hash, byteSize: MAX_CLOUD_BLOB_BYTES + 1, mimeType: 'video/mp4' });
  const work: MediaAsset[] = [
    { id: 'm1', kind: 'video', sourceUrl: movie, posterUrl: still, status: 'pending' },
    { id: 'm2', kind: 'live_photo', sourceUrl: still, motionUrl: movie, status: 'pending' },
  ];
  const result = await archiveMediaAssets(
    work,
    fetchAsset,
    url,
    settings,
    new AbortController().signal,
  );
  expect(result.manifest).toMatchObject([
    { id: 'm1', status: 'remote_only', posterBlobHash: hash, blobHash: null },
    { id: 'm2', status: 'local', blobHash: hash, motionBlobHash: null },
  ]);
  expect(result.mappings.map((m) => m.id)).toEqual(['m1', 'motion:m2']);
  expect(fetchAsset).toHaveBeenCalledTimes(2);
});

it('keeps an unresolved player degraded without trying to download the article as a video', async () => {
  const fetchAsset = vi.fn<FetchAsset>();
  fetchAsset.mockResolvedValue({ hash, byteSize: 64, mimeType: 'image/png' });
  const player: MediaAsset = {
    id: 'm1',
    kind: 'video',
    sourceUrl: url,
    posterUrl: still,
    status: 'remote_only',
    archiveState: 'failed',
  };
  const { manifest } = await archiveMediaAssets(
    [player],
    fetchAsset,
    url,
    settings,
    new AbortController().signal,
  );
  expect(fetchAsset).toHaveBeenCalledOnce();
  expect(fetchAsset.mock.calls[0]?.[0]).toBe(still);
  expect(manifest).toMatchObject([{ ...player, posterBlobHash: hash }]);
});
