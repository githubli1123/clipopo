import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { createRunnerNetworkGuard } from '../security/network-guard.js';
import { archiveCloudJobMedia } from './cloud-media-archiver.js';

it('distinguishes missing posters, stills returned for motion, and unavailable player sources', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK4cAAAAASUVORK5CYII=',
    'base64',
  );
  const hash = createHash('sha256').update(png).digest('hex');
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url ?? '');
    if (req.url === '/img/forbidden.png') {
      res.writeHead(403).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'image/png' }).end(png);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('expected TCP port');
    const fixtureBaseUrl = 'http://127.0.0.1:' + String(address.port);
    const updates = await archiveCloudJobMedia({
      jobId: 'job',
      leaseId: 'lease',
      refererUrl: fixtureBaseUrl + '/articles/public-rich',
      userAgent: 'clipopo test',
      cookies: [],
      proxy: undefined,
      timeoutMs: 5000,
      networkGuard: createRunnerNetworkGuard({ allowLoopbackForTest: true }),
      logger: { warn: vi.fn() },
      serverClient: {
        checkBlobs: () => Promise.resolve({ existing: [hash], missing: [] }),
        uploadBlob: vi.fn(),
      },
      mediaWorkList: [
        {
          id: 'm1',
          kind: 'video',
          sourceUrl: `${fixtureBaseUrl}/video/demo.mp4`,
          posterUrl: `${fixtureBaseUrl}/img/forbidden.png`,
          status: 'remote_only',
        },
        {
          id: 'm2',
          kind: 'live_photo',
          sourceUrl: `${fixtureBaseUrl}/img/hero.png`,
          motionUrl: `${fixtureBaseUrl}/img/poster.png`,
          status: 'pending',
        },
        {
          id: 'm3',
          kind: 'embed',
          sourceUrl: `${fixtureBaseUrl}/articles/public-rich`,
          posterUrl: `${fixtureBaseUrl}/img/poster.png`,
          status: 'remote_only',
        },
        {
          id: 'm4',
          role: 'decorative',
          kind: 'video',
          sourceUrl: `${fixtureBaseUrl}/articles/public-rich`,
          posterUrl: `${fixtureBaseUrl}/img/poster.png`,
          status: 'remote_only',
          archiveState: 'failed',
        },
      ],
    });
    expect(requests).not.toContain('/articles/public-rich');
    expect(requests).not.toContain('/video/demo.mp4');
    expect(updates).toEqual([
      { mediaId: 'm1', status: 'remote_only', archiveState: 'failed' },
      {
        mediaId: 'm2',
        blobHash: hash,
        posterBlobHash: hash,
        motionBlobHash: null,
        status: 'local',
        archiveState: 'failed',
      },
      {
        mediaId: 'm3',
        posterBlobHash: hash,
        status: 'remote_only',
        archiveState: 'metadata_only',
      },
      {
        mediaId: 'm4',
        posterBlobHash: hash,
        status: 'remote_only',
        archiveState: 'failed',
      },
    ]);
  } finally {
    await server[Symbol.asyncDispose]();
  }
});
