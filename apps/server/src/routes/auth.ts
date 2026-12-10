import { randomUUID } from 'node:crypto';
import {
  createAppError,
  LoginRequestSchema,
  RegisterRequestSchema,
  type AuthSessionResponse,
} from '@clipopo/shared';
import { Hono, type MiddlewareHandler } from 'hono';
import { hashPassword, signAccessToken, verifyPassword } from '../auth/crypto.js';
import { createRateLimitMiddleware } from '../auth/rate-limit.js';
import type { ServerAppVariables } from '../http.js';
import type { AuthRepository } from '../repositories/types.js';
import { okEnvelope, parseJsonBody, requireAuthUser } from './helpers.js';

export interface AuthRateLimitConfig {
  readonly windowMs?: number;
  readonly loginMax?: number;
  readonly registerMax?: number;
  readonly now?: () => number;
}

const DEFAULT_AUTH_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_LOGIN_MAX = 20;
const DEFAULT_REGISTER_MAX = 10;

export function createAuthRoutes(deps: {
  readonly authRepo: AuthRepository;
  readonly jwtSecret: string;
  readonly authMiddleware: MiddlewareHandler<{ Variables: ServerAppVariables }>;
  readonly rateLimit?: AuthRateLimitConfig;
}): Hono<{ Variables: ServerAppVariables }> {
  const router = new Hono<{ Variables: ServerAppVariables }>();
  const windowMs = deps.rateLimit?.windowMs ?? DEFAULT_AUTH_WINDOW_MS;
  const registerLimiter = createRateLimitMiddleware({
    scope: 'auth-register',
    windowMs,
    maxRequests: deps.rateLimit?.registerMax ?? DEFAULT_REGISTER_MAX,
    now: deps.rateLimit?.now,
  });
  const loginLimiter = createRateLimitMiddleware({
    scope: 'auth-login',
    windowMs,
    maxRequests: deps.rateLimit?.loginMax ?? DEFAULT_LOGIN_MAX,
    now: deps.rateLimit?.now,
  });

  router.post('/register', registerLimiter, async (c) => {
    const input = await parseJsonBody(c, RegisterRequestSchema);
    const email = input.email.trim().toLowerCase();

    const existing = await deps.authRepo.findUserByEmail(email);
    if (existing) {
      throw Object.assign(
        new Error('Email already registered'),
        createAppError('CONFLICT', 'Email already registered', { retryable: false }),
      );
    }

    const userId = randomUUID();
    const deviceId = randomUUID();
    const passwordHash = await hashPassword(input.password);
    const { user, device } = await deps.authRepo.createUserWithDevice({
      userId,
      email,
      passwordHash,
      deviceId,
      deviceName: input.deviceName,
      platform: input.platform,
    });

    const accessToken = signAccessToken(
      { userId: user.id, email: user.email, deviceId: device.id },
      deps.jwtSecret,
    );
    const payload: AuthSessionResponse = { accessToken, user, device };
    return okEnvelope(c, payload, 201);
  });

  router.post('/login', loginLimiter, async (c) => {
    const input = await parseJsonBody(c, LoginRequestSchema);
    const email = input.email.trim().toLowerCase();

    const user = await deps.authRepo.findUserByEmail(email);
    if (!user) {
      throw Object.assign(
        new Error('Invalid email or password'),
        createAppError('UNAUTHORIZED', 'Invalid email or password', { retryable: false }),
      );
    }

    const valid = await verifyPassword(input.password, user.passwordHash);
    if (!valid) {
      throw Object.assign(
        new Error('Invalid email or password'),
        createAppError('UNAUTHORIZED', 'Invalid email or password', { retryable: false }),
      );
    }

    const deviceId = input.deviceId?.trim() || randomUUID();
    const device = await deps.authRepo.upsertDevice({
      userId: user.id,
      deviceId,
      deviceName: input.deviceName,
      platform: input.platform,
    });

    const accessToken = signAccessToken(
      { userId: user.id, email: user.email, deviceId: device.id },
      deps.jwtSecret,
    );
    const payload: AuthSessionResponse = {
      accessToken,
      user: {
        id: user.id,
        email: user.email,
        createdAt: user.createdAt,
      },
      device,
    };
    return okEnvelope(c, payload, 200);
  });

  router.get('/me', deps.authMiddleware, async (c) => {
    const authUser = requireAuthUser(c);
    const user = await deps.authRepo.findUserById(authUser.userId);
    if (!user) {
      throw Object.assign(
        new Error('User not found'),
        createAppError('UNAUTHORIZED', 'User not found', { retryable: false }),
      );
    }
    return okEnvelope(c, {
      user: {
        id: user.id,
        email: user.email,
        createdAt: user.createdAt,
      },
      deviceId: authUser.deviceId,
    });
  });

  return router;
}
