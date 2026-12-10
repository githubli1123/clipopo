import { throwAppError } from '@clipopo/shared';
import type { MiddlewareHandler } from 'hono';
import type { ServerAppVariables } from '../http.js';
import { verifyAccessToken } from './crypto.js';

export function createAuthMiddleware(
  jwtSecret: string,
): MiddlewareHandler<{ Variables: ServerAppVariables }> {
  return async (c, next) => {
    const rawAuth = c.req.header('authorization');
    if (!rawAuth || !rawAuth.startsWith('Bearer ')) {
      throwAppError('UNAUTHORIZED', 'Missing bearer token', { retryable: false });
    }

    const token = rawAuth.slice('Bearer '.length).trim();
    const payload = verifyAccessToken(token, jwtSecret);
    if (!payload) {
      throwAppError('UNAUTHORIZED', 'Invalid or expired access token', { retryable: false });
    }

    c.set('authUser', {
      userId: payload.sub,
      email: payload.email,
      deviceId: payload.did,
    });
    await next();
  };
}
