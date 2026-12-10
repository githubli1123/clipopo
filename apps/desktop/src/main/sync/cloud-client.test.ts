import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { DesktopAuthSession } from '../db/types.js';
import { CloudApiClient } from './cloud-client.js';

const TRACE_RE = /^[A-Za-z0-9._-]{1,128}$/;

function createTestSession(): DesktopAuthSession {
  return {
    serverUrl: 'http://127.0.0.1:8787/',
    accessToken: 'jwt-token-value',
    user: { id: 'u1', email: 'u1@example.com', createdAt: '2026-12-10T00:00:00.000Z' },
    device: {
      id: 'd1',
      userId: 'u1',
      name: 'Win',
      platform: 'desktop_win',
      lastSeenAt: '2026-12-10T00:00:00.000Z',
      createdAt: '2026-12-10T00:00:00.000Z',
    },
  };
}

describe('CloudApiClient', () => {
  it('attaches x-trace-id header on JSON envelope and blob requests', async () => {
    const seenTraceIds: string[] = [];
    const session = createTestSession();
    const payload = new Uint8Array([1, 2, 3, 4]);
    const expectedHash = createHash('sha256').update(payload).digest('hex');

    const mockFetch = vi.fn<typeof fetch>((input, init) => {
      const headers = new Headers(init?.headers);
      const traceId = headers.get('x-trace-id') ?? '';
      seenTraceIds.push(traceId);

      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/v1/sync/push')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              traceId,
              value: { synced: [], conflicts: [], revoked: [] },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/v1/blobs/') && init?.method === 'PUT') {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, traceId }), { status: 200 }),
        );
      }
      if (url.includes('/v1/blobs/') && init?.method === 'GET') {
        return Promise.resolve(
          new Response(Buffer.from(payload), {
            status: 200,
            headers: { 'content-type': 'image/png' },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            traceId,
            value: {
              accessToken: 'tok',
              user: session.user,
              device: session.device,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    });

    const client = new CloudApiClient(mockFetch);
    await client.login(session.serverUrl, {
      email: 'u1@example.com',
      password: 'password123',
      deviceName: 'Win',
      platform: 'desktop_win',
    });
    await client.pushSync(session, { deviceId: 'd1', docs: [], revokes: [] });
    await client.uploadBlob(session, expectedHash, payload, 'image/png');
    const dl = await client.downloadBlob(session, expectedHash);

    expect(dl.ok).toBe(true);
    expect(seenTraceIds).toHaveLength(4);
    for (const id of seenTraceIds) {
      expect(TRACE_RE.test(id)).toBe(true);
    }
  });

  it('rejects downloaded blobs whose sha256 does not match the requested hash', async () => {
    const session = createTestSession();
    const expectedHash = createHash('sha256').update(Buffer.from('expected')).digest('hex');

    const mockFetch = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(Buffer.from('corrupted-bytes'), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        }),
      ),
    );

    const client = new CloudApiClient(mockFetch);
    const res = await client.downloadBlob(session, expectedHash);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('STORAGE_IO_ERROR');
      expect(res.error.message).toContain('integrity mismatch');
    }
  });

  it('maps HTTP 401 on blob upload and download to UNAUTHORIZED', async () => {
    const session = createTestSession();
    const bytes = new Uint8Array([9, 8, 7]);
    const hash = createHash('sha256').update(bytes).digest('hex');
    const mockFetch = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(null, { status: 401 })),
    );

    const client = new CloudApiClient(mockFetch);
    const up = await client.uploadBlob(session, hash, bytes, 'image/png');
    const dl = await client.downloadBlob(session, hash);

    expect(up.ok).toBe(false);
    expect(dl.ok).toBe(false);
    if (!up.ok && !dl.ok) {
      expect(up.error.code).toBe('UNAUTHORIZED');
      expect(up.error.retryable).toBe(false);
      expect(dl.error.code).toBe('UNAUTHORIZED');
      expect(dl.error.retryable).toBe(false);
    }
  });
});
