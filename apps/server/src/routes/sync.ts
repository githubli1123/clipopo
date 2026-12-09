import {
  createAppError,
  SyncPushRequestSchema,
  type SyncConflict,
  type SyncPushAck,
  type SyncPushResponse,
  type SyncRevokeAck,
} from '@clipopo/shared';
import { Hono, type MiddlewareHandler } from 'hono';
import type { ServerAppVariables } from '../http.js';
import type { AuthRepository, DocumentRepository } from '../repositories/types.js';
import { okEnvelope, parseJsonBody, requireAuthUser } from './helpers.js';

function parseCursorAndLimit(
  rawCursor: string | undefined,
  rawLimit: string | undefined,
): { readonly cursor: number; readonly limit: number } {
  const cursor = rawCursor === undefined ? 0 : Number(rawCursor);
  const limit = rawLimit === undefined ? 100 : Number(rawLimit);
  if (!Number.isInteger(cursor) || cursor < 0) {
    throw Object.assign(
      new Error('Invalid sync cursor'),
      createAppError('INVALID_INPUT', 'cursor must be a non-negative integer', {
        retryable: false,
      }),
    );
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw Object.assign(
      new Error('Invalid sync limit'),
      createAppError('INVALID_INPUT', 'limit must be an integer between 1 and 500', {
        retryable: false,
      }),
    );
  }
  return { cursor, limit };
}

export function createSyncRoutes(deps: {
  readonly authRepo: AuthRepository;
  readonly docRepo: DocumentRepository;
  readonly authMiddleware: MiddlewareHandler<{ Variables: ServerAppVariables }>;
}): Hono<{ Variables: ServerAppVariables }> {
  const router = new Hono<{ Variables: ServerAppVariables }>();

  router.use('*', deps.authMiddleware);

  router.post('/push', async (c) => {
    const authUser = requireAuthUser(c);
    const input = await parseJsonBody(c, SyncPushRequestSchema);

    await deps.authRepo.touchDevice(authUser.userId, input.deviceId);

    const synced: SyncPushAck[] = [];
    const conflicts: SyncConflict[] = [];
    const revoked: SyncRevokeAck[] = [];

    for (const doc of input.docs) {
      const res = await deps.docRepo.pushDoc(authUser.userId, doc);
      if (res.kind === 'synced') {
        synced.push(res.ack);
      } else {
        conflicts.push(res.conflict);
      }
    }

    for (const item of input.revokes) {
      const ack = await deps.docRepo.revokeDoc(authUser.userId, item);
      if (ack) {
        revoked.push(ack);
      }
    }

    const payload: SyncPushResponse = { synced, conflicts, revoked };
    return okEnvelope(c, payload, 200);
  });

  router.get('/pull', async (c) => {
    const authUser = requireAuthUser(c);
    const { cursor, limit } = parseCursorAndLimit(c.req.query('cursor'), c.req.query('limit'));
    const pullRes = await deps.docRepo.pullSince(authUser.userId, cursor, limit);
    return okEnvelope(c, pullRes, 200);
  });

  return router;
}
