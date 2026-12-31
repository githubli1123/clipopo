import { createHash } from 'node:crypto';
import { ClaimClipJobResponseSchema, type AuthSessionResponse } from '@clipopo/shared';
import { expect } from 'vitest';
import { z } from 'zod';
import type { ServerApp } from '../http.js';

export async function value(res: Response) {
  expect(res.ok).toBe(true);
  return z
    .object({ ok: z.literal(true), value: z.record(z.string(), z.unknown()) })
    .parse(await res.json()).value;
}

export async function upload(
  app: ServerApp,
  owner: AuthSessionResponse,
  bytes: Buffer,
  mime: string,
) {
  const hash = createHash('sha256').update(bytes).digest('hex');
  const result = await app.request('/v1/blobs/' + hash, {
    method: 'PUT',
    body: new Uint8Array(bytes),
    headers: { authorization: 'Bearer ' + owner.accessToken, 'Content-Type': mime },
  });
  expect(result.ok).toBe(true);
  return hash;
}

export async function claimVideo(app: ServerApp, runner: string, ownerId: string) {
  const res = await app.request('/v1/runner/jobs/claim', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + runner, 'Content-Type': 'application/json' },
    body: JSON.stringify({ pools: ['video'], ownerId }),
  });
  const { claimed } = ClaimClipJobResponseSchema.parse(await value(res));
  if (!claimed) throw new Error('Expected a queued video');
  const {
    job: { id },
    lease,
  } = claimed;
  const save = (checkpoint: object) =>
    app.request('/v1/runner/jobs/' + id + '/checkpoint', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + runner,
        'content-type': 'application/json',
        'x-runner-owner': lease.ownerId,
      },
      body: JSON.stringify({
        leaseId: lease.leaseId,
        checkpoint: { jobId: id, mediaId: 'm2', ...checkpoint },
      }),
    });
  return { ...claimed, save };
}
