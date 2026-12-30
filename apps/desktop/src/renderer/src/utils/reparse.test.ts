import type { MediaAsset } from '@clipopo/shared';
import { expect, it } from 'vitest';
import { detectDocDegradedStatus } from './reparse.js';

function status(asset: MediaAsset) {
  const now = new Date().toISOString();
  return detectDocDegradedStatus(
    {
      id: 'doc',
      title: '实况图',
      kind: 'article_clip',
      sourceUrl: 'https://example.org/post',
      contentMd: '![实况图](media://m1)',
      tags: [],
      author: null,
      publishedAt: null,
      clipRule: null,
      wordCount: 3,
      assetHashes: [],
      syncStatus: 'synced',
      baseVersion: 1,
      conflictOf: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      mediaManifest: [asset],
    },
    null,
  );
}

it('offers repair only with a usable motion URL and clears the warning after both parts arrive', () => {
  const still: MediaAsset = {
    id: 'm1',
    kind: 'live_photo',
    sourceUrl: 'https://example.org/photo.jpg',
    status: 'local',
    blobHash: 'a'.repeat(64),
    archiveState: 'failed',
  };
  expect(status(still)?.suggestedArticleMode).toBe('full');
  expect(status(still)?.message).toContain('缺少动态片段');
  const motion = { ...still, motionUrl: 'https://example.org/motion.mp4' };
  expect(status(motion)).toMatchObject({
    suggestedArticleMode: 'repair_media',
    failedMediaCount: 1,
  });
  expect(
    status({ ...motion, motionBlobHash: 'b'.repeat(64), archiveState: 'archived' }),
  ).toBeNull();
  for (const kind of ['video', 'embed'] as const) {
    const warning = status({ ...still, kind });
    expect(warning?.suggestedArticleMode).toBe('full');
    expect(warning?.message).toContain('视频或封面');
  }
});
