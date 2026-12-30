import { throwAppError } from '@clipopo/shared';
import type { MiddlewareHandler } from 'hono';
import type { ServerAppVariables } from '../http.js';
import { verifyAccessToken } from './crypto.js';

export type VerifyActiveDeviceFn = (userId: string, deviceId: string) => Promise<boolean>;

export function createAuthMiddleware(
  jwtSecret: string,
  verifyActiveDevice?: VerifyActiveDeviceFn,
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

    if (verifyActiveDevice) {
      const active = await verifyActiveDevice(payload.sub, payload.did);
      if (!active) {
        throwAppError('UNAUTHORIZED', 'Device session has been revoked', { retryable: false });
      }
    }

    c.set('authUser', {
      userId: payload.sub,
      email: payload.email,
      deviceId: payload.did,
      expiresAt: new Date(payload.exp * 1000),
    });
    await next();
  };
}
