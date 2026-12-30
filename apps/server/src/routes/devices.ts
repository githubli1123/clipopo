import {
  MobilePushPreferenceSchema,
  ReorderRunnerDevicesRequestSchema,
  throwAppError,
  UpdateDeviceRequestSchema,
  type DeviceListResponse,
} from '@clipopo/shared';
import { Hono, type MiddlewareHandler } from 'hono';
import type { ServerAppVariables } from '../http.js';
import type {
  AuthRepository,
  ClipJobRepository,
  MobilePushRepository,
} from '../repositories/types.js';
import { BODY_LIMITS, createBodyLimitMiddleware } from './body-limit.js';
import { okEnvelope, parseJsonBody, requireAuthUser } from './helpers.js';

export function createDeviceRoutes(deps: {
  readonly mobilePush: MobilePushRepository;
  readonly authRepo: AuthRepository;
  readonly clipJobRepo: ClipJobRepository;
  readonly authMiddleware: MiddlewareHandler<{ Variables: ServerAppVariables }>;
  readonly onlineTtlMs: number;
  readonly clock: () => Date;
}): Hono<{ Variables: ServerAppVariables }> {
  const router = new Hono<{ Variables: ServerAppVariables }>();

  router.use('*', deps.authMiddleware);

  router.get('/', async (c) => {
    const authUser = requireAuthUser(c);
    const devices = await deps.authRepo.listDevices(
      authUser.userId,
      deps.clock(),
      deps.onlineTtlMs,
    );
    const payload: DeviceListResponse = { devices };
    return okEnvelope(c, payload, 200);
  });

  router.get('/mobile-push', async (c) => {
    const { userId, deviceId } = requireAuthUser(c);
    const enabled = await deps.mobilePush.enabled(userId, deviceId);
    return okEnvelope(c, { enabled });
  });

  router.put('/mobile-push', createBodyLimitMiddleware(1024), async (c) => {
    const { userId, deviceId, expiresAt } = requireAuthUser(c);
    const input = await parseJsonBody(c, MobilePushPreferenceSchema);
    await deps.mobilePush.setPreference(userId, deviceId, expiresAt, input);
    return okEnvelope(c, { enabled: input.enabled });
  });

  router.post('/heartbeat', async (c) => {
    const authUser = requireAuthUser(c);
    const device = await deps.authRepo.touchDevice(
      authUser.userId,
      authUser.deviceId,
      deps.clock(),
    );
    if (!device) {
      throwAppError('UNAUTHORIZED', 'Device session has been revoked', { retryable: false });
    }
    return okEnvelope(c, { device }, 200);
  });

  router.put('/runner-order', createBodyLimitMiddleware(BODY_LIMITS.auth), async (c) => {
    const authUser = requireAuthUser(c);
    const input = await parseJsonBody(c, ReorderRunnerDevicesRequestSchema);
    const devices = await deps.authRepo.reorderRunnerDevices(
      authUser.userId,
      input.orderedDeviceIds,
      deps.clock(),
      deps.onlineTtlMs,
    );
    const payload: DeviceListResponse = { devices };
    return okEnvelope(c, payload, 200);
  });

  router.patch('/:deviceId', createBodyLimitMiddleware(BODY_LIMITS.auth), async (c) => {
    const authUser = requireAuthUser(c);
    const deviceId = c.req.param('deviceId');
    const input = await parseJsonBody(c, UpdateDeviceRequestSchema);
    const device = await deps.authRepo.updateDevice(
      authUser.userId,
      deviceId,
      input,
      deps.clock(),
      deps.onlineTtlMs,
    );
    if (!device) {
      throwAppError('NOT_FOUND', 'Device not found', { retryable: false });
    }
    return okEnvelope(c, { device }, 200);
  });

  router.delete('/:deviceId', async (c) => {
    const authUser = requireAuthUser(c);
    const deviceId = c.req.param('deviceId');
    const now = deps.clock();
    const releasedLeases = await deps.clipJobRepo.releaseLeasesForRevokedDevice(
      authUser.userId,
      deviceId,
      now,
    );
    const revoked = await deps.authRepo.revokeDevice(authUser.userId, deviceId);
    if (!revoked) {
      throwAppError('NOT_FOUND', 'Device not found', { retryable: false });
    }
    return okEnvelope(c, { deviceId, revoked: true, releasedLeases }, 200);
  });

  return router;
}
