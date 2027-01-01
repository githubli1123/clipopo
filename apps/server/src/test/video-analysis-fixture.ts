import { ClipJobDtoSchema, type VideoAnalysisInput } from '@clipopo/shared';
import { documents } from '../db/schema.js';
import { app, session, conn, call } from './ai-fixture.js';
import { upload, value } from './ai-requests.js';

export const path = 'clip-jobs/video-analysis';
export async function setup(kind = 'video_note'): Promise<VideoAnalysisInput> {
  const mediaManifest = [
    {
      id: 'v1',
      kind: 'video' as const,
      status: 'remote_only' as const,
      sourceUrl: 'https://example.org/v',
    },
  ];
  await conn.db.insert(documents).values({
    id: 'original',
    kind,
    userId: session.user.id,
    title: '演示',
    contentMd: '手写批注',
    syncSeq: 0,
    mediaManifest,
  });
  return {
    docId: 'original',
    mediaId: 'v1',
    baseVersion: 1,
    sourceHash: null,
    mode: 'transcript',
    durationSec: 3600,
    longConfirmed: false,
    audio: await Promise.all(
      [0, 1800].map(async (startSec) => ({
        startSec,
        hash: await upload(app, session, Buffer.alloc(100, startSec ? 1 : 0), 'audio/mpeg'),
        byteSize: 100,
      })),
    ),
    frames: [],
    text: '',
  };
}
export async function start(input: VideoAnalysisInput, maxCredits = 2) {
  return ClipJobDtoSchema.parse((await value(await call(path, { input, maxCredits }))).job);
}
