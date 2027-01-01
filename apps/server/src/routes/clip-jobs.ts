import { timingSafeEqual } from 'node:crypto';
import { clipDocument } from '@clipopo/clip-engine';
import type { CloudBlobStoragePort } from '@clipopo/core';
import {
  ClaimClipJobRequestSchema,
  CompleteClipJobRequestSchema,
  FailClipJobRequestSchema,
  JobAiRequestSchema,
  VideoAnalysisInputSchema,
  StartVideoAnalysisSchema,
  ListClipJobsQuerySchema,
  RenewClipJobLeaseRequestSchema,
  ReportClipJobGateRequestSchema,
  SubmitClipJobCheckpointRequestSchema,
  SubmitClipJobSchema,
  SubmitHtmlSnapshotRequestSchema,
  TakeoverClipJobRequestSchema,
  throwAppError,
  toAppException,
  type ClaimClipJobResponse,
  type JobAiResponse,
  type SubmitHtmlSnapshotResponse,
} from '@clipopo/shared';
import { Hono, type MiddlewareHandler } from 'hono';
import type { JobAiGateway } from '../ai/gateway.js';
import { verifyAccessToken } from '../auth/crypto.js';
import type { SiteSpecRegistry } from '../clip/site-spec-registry.js';
import type { ServerAppVariables } from '../http.js';
import type { JobSchedulerConfig } from '../jobs/runner-scheduler.js';
import type {
  AuthRepository,
  BlobRepository,
  ClipJobRepository,
  RunnerClaimCaller,
} from '../repositories/types.js';
import { BODY_LIMITS, createBodyLimitMiddleware } from './body-limit.js';
import { okEnvelope, parseJsonBody, requireAuthUser, type ServerContext } from './helpers.js';
import { registerRunnerAuxRoutes } from './runner-job-blobs.js';

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

async function resolveRunnerCaller(
  c: ServerContext,
  deps: {
    readonly jwtSecret: string;
    readonly runnerToken?: string;
    readonly authRepo: AuthRepository;
  },
  requestedOwnerId?: string,
): Promise<RunnerClaimCaller> {
  const rawAuth = c.req.header('authorization');
  if (!rawAuth || !rawAuth.startsWith('Bearer ')) {
    throwAppError('UNAUTHORIZED', 'Missing bearer token', { retryable: false });
  }
  const token = rawAuth.slice('Bearer '.length).trim();

  if (deps.runnerToken && constantTimeEquals(token, deps.runnerToken)) {
    const owner =
      requestedOwnerId?.trim() || c.req.header('x-runner-owner')?.trim() || 'cloud:default';
    return { kind: 'cloud', ownerId: owner };
  }

  const payload = verifyAccessToken(token, deps.jwtSecret);
  if (!payload) {
    throwAppError('UNAUTHORIZED', 'Invalid or expired access token', { retryable: false });
  }
  const active = await deps.authRepo.isDeviceActive(payload.sub, payload.did);
  if (!active) {
    throwAppError('UNAUTHORIZED', 'Device session has been revoked', { retryable: false });
  }
  return { kind: 'desktop', userId: payload.sub, deviceId: payload.did };
}

export function createUserClipJobRoutes(deps: {
  readonly ai?: JobAiGateway;
  readonly clipJobRepo: ClipJobRepository;
  readonly authMiddleware: MiddlewareHandler<{ Variables: ServerAppVariables }>;
  readonly schedulerConfig: JobSchedulerConfig;
  readonly clock: () => Date;
}): Hono<{ Variables: ServerAppVariables }> {
  const router = new Hono<{ Variables: ServerAppVariables }>();
  router.use('*', deps.authMiddleware);

  router.post('/', createBodyLimitMiddleware(BODY_LIMITS.auth), async (c) => {
    const authUser = requireAuthUser(c);
    const input = await parseJsonBody(c, SubmitClipJobSchema);
    const result = await deps.clipJobRepo.submitJob(authUser.userId, input, deps.clock());
    return okEnvelope(c, result, 200);
  });

  router.get('/', async (c) => {
    const { userId } = requireAuthUser(c);
    const query = ListClipJobsQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      throwAppError('INVALID_INPUT', 'Invalid clip job list query', { retryable: false });
    }
    return okEnvelope(c, await deps.clipJobRepo.listJobsForUser(userId, query.data, deps.clock()));
  });

  router.get('/:jobId', async (c) => {
    const authUser = requireAuthUser(c);
    const job = await deps.clipJobRepo.getJobForUser(
      authUser.userId,
      c.req.param('jobId'),
      deps.clock(),
    );
    if (!job) {
      throwAppError('NOT_FOUND', 'Clip job not found', { retryable: false });
    }
    return okEnvelope(c, { job }, 200);
  });

  router.post(
    '/video-analysis/estimate',
    createBodyLimitMiddleware(BODY_LIMITS.auth),
    async (c) => {
      const { userId } = requireAuthUser(c);
      if (!deps.ai) throwAppError('INTERNAL_ERROR', '服务端未启用视频分析。');
      const { credits, steps, completedDocId } = await deps.ai.plan(
        userId,
        await parseJsonBody(c, VideoAnalysisInputSchema),
      );
      return okEnvelope(c, { credits, steps, completedDocId });
    },
  );
  router.post('/video-analysis', createBodyLimitMiddleware(BODY_LIMITS.auth), async (c) => {
    const { userId } = requireAuthUser(c);
    if (!deps.ai) throwAppError('INTERNAL_ERROR', '服务端未启用视频分析。');
    const { input, maxCredits } = await parseJsonBody(c, StartVideoAnalysisSchema);
    const { jobId } = await deps.ai.plan(userId, input, maxCredits);
    const job = await deps.clipJobRepo.getJobForUser(userId, jobId, deps.clock());
    return okEnvelope(c, { job });
  });

  router.post('/:jobId/ai', createBodyLimitMiddleware(BODY_LIMITS.auth), async (c) => {
    const { userId } = requireAuthUser(c);
    const input = await parseJsonBody(c, JobAiRequestSchema);
    if (!deps.ai) throwAppError('INTERNAL_ERROR', '服务端未启用云端分析。');
    const checkpoint = await deps.ai.run(userId, c.req.param('jobId'), input);
    return okEnvelope<JobAiResponse>(c, { checkpoint });
  });

  router.post('/:jobId/cancel', async (c) => {
    const authUser = requireAuthUser(c);
    const job = await deps.clipJobRepo.cancelJob(
      authUser.userId,
      c.req.param('jobId'),
      deps.clock(),
    );
    if (job.status === 'canceled') deps.ai?.cancel(job.id);
    return okEnvelope(c, { job }, 200);
  });

  router.post(
    '/:jobId/confirm-duration',
    createBodyLimitMiddleware(BODY_LIMITS.auth),
    async (c) => {
      const { userId } = requireAuthUser(c);
      const job = await deps.clipJobRepo.confirmLongVideo(
        userId,
        c.req.param('jobId'),
        deps.clock(),
      );
      return okEnvelope(c, { job }, 200);
    },
  );

  router.post('/:jobId/takeover', createBodyLimitMiddleware(BODY_LIMITS.auth), async (c) => {
    const authUser = requireAuthUser(c);
    const input = (await c.req.text()).trim()
      ? await parseJsonBody(c, TakeoverClipJobRequestSchema)
      : {};
    if (input.deviceId && input.deviceId !== authUser.deviceId) {
      throwAppError('FORBIDDEN', '请在需要验证的电脑上接管任务。', { retryable: false });
    }
    const claimed = await deps.clipJobRepo.takeoverWaitingJob(
      authUser.userId,
      c.req.param('jobId'),
      authUser.deviceId,
      deps.schedulerConfig.humanLeaseTtlMs,
      deps.clock(),
    );
    return okEnvelope(c, { claimed }, 200);
  });

  return router;
}

export function createRunnerJobRoutes(deps: {
  readonly jwtSecret: string;
  readonly runnerToken?: string;
  readonly authRepo: AuthRepository;
  readonly clipJobRepo: ClipJobRepository;
  readonly blobRepo: BlobRepository;
  readonly blobStorage: CloudBlobStoragePort;
  readonly siteSpecRegistry: SiteSpecRegistry;
  readonly schedulerConfig: JobSchedulerConfig;
  readonly clock: () => Date;
}): Hono<{ Variables: ServerAppVariables }> {
  const router = new Hono<{ Variables: ServerAppVariables }>();

  registerRunnerAuxRoutes(router, {
    resolveCaller: (c) => resolveRunnerCaller(c, deps),
    clipJobRepo: deps.clipJobRepo,
    blobRepo: deps.blobRepo,
    blobStorage: deps.blobStorage,
    siteSpecRegistry: deps.siteSpecRegistry,
    clock: deps.clock,
  });

  router.post('/claim', createBodyLimitMiddleware(BODY_LIMITS.auth), async (c) => {
    const input = await parseJsonBody(c, ClaimClipJobRequestSchema);
    const caller = await resolveRunnerCaller(c, deps, input.ownerId);
    const claimed = await deps.clipJobRepo.claimNextJob(
      caller,
      input.pools,
      deps.schedulerConfig,
      deps.clock(),
    );
    const payload: ClaimClipJobResponse = { claimed };
    return okEnvelope(c, payload, 200);
  });

  router.post('/:jobId/renew', createBodyLimitMiddleware(BODY_LIMITS.auth), async (c) => {
    const caller = await resolveRunnerCaller(c, deps);
    const input = await parseJsonBody(c, RenewClipJobLeaseRequestSchema);
    const lease = await deps.clipJobRepo.renewLease(
      c.req.param('jobId'),
      caller,
      input.leaseId,
      deps.schedulerConfig.leaseTtlMs,
      deps.clock(),
    );
    return okEnvelope(c, { lease }, 200);
  });

  router.post('/:jobId/snapshot', createBodyLimitMiddleware(BODY_LIMITS.clean), async (c) => {
    const caller = await resolveRunnerCaller(c, deps);
    const jobId = c.req.param('jobId');
    const input = await parseJsonBody(c, SubmitHtmlSnapshotRequestSchema);
    const { userId } = await deps.clipJobRepo.verifyActiveLeaseOwner(
      jobId,
      caller,
      input.leaseId,
      deps.clock(),
    );

    const storageKey = `job-snapshots/${userId}/${jobId}/html_snapshot.json`;
    const encoded = new TextEncoder().encode(JSON.stringify(input.snapshot));
    const putRes = await deps.blobStorage.put(storageKey, encoded, 'application/json');
    if (!putRes.ok) {
      throw toAppException(putRes.error);
    }

    const cleanResult = await clipDocument(input.snapshot, deps.siteSpecRegistry.getSpecs());
    const recorded = await deps.clipJobRepo.recordSnapshotAndCleanResult({
      jobId,
      caller,
      leaseId: input.leaseId,
      snapshotStorageKey: storageKey,
      finalUrl: input.snapshot.url,
      cleanResult,
      now: deps.clock(),
    });

    if (!recorded.ok || cleanResult.status !== 'ok') {
      const failedPayload: SubmitHtmlSnapshotResponse = {
        outcome: 'failed',
        job: recorded.job,
        message: recorded.message ?? 'Server clean failed',
      };
      return okEnvelope(c, failedPayload, 200);
    }

    const okPayload: SubmitHtmlSnapshotResponse = {
      outcome: 'cleaned',
      job: recorded.job,
      mediaWorkList: cleanResult.media,
      ...(cleanResult.diagnostics ? { diagnostics: cleanResult.diagnostics } : {}),
    };
    return okEnvelope(c, okPayload, 200);
  });

  router.post('/:jobId/checkpoint', createBodyLimitMiddleware(BODY_LIMITS.clean), async (c) => {
    const caller = await resolveRunnerCaller(c, deps);
    const input = await parseJsonBody(c, SubmitClipJobCheckpointRequestSchema);
    await deps.clipJobRepo.saveCheckpoint({
      jobId: c.req.param('jobId'),
      caller,
      leaseId: input.leaseId,
      checkpoint: input.checkpoint,
      now: deps.clock(),
    });
    return okEnvelope(c, { saved: true }, 200);
  });

  router.post('/:jobId/complete', createBodyLimitMiddleware(BODY_LIMITS.auth), async (c) => {
    const caller = await resolveRunnerCaller(c, deps);
    const input = await parseJsonBody(c, CompleteClipJobRequestSchema);
    const job = await deps.clipJobRepo.completeJob(
      c.req.param('jobId'),
      caller,
      input,
      deps.clock(),
    );
    return okEnvelope(c, { job }, 200);
  });

  router.post('/:jobId/gate', createBodyLimitMiddleware(BODY_LIMITS.auth), async (c) => {
    const caller = await resolveRunnerCaller(c, deps);
    const input = await parseJsonBody(c, ReportClipJobGateRequestSchema);
    const job = await deps.clipJobRepo.reportGate(
      c.req.param('jobId'),
      caller,
      input,
      deps.schedulerConfig.deviceOnlineTtlMs,
      deps.clock(),
    );
    return okEnvelope(c, { job }, 200);
  });

  router.post('/:jobId/fail', createBodyLimitMiddleware(BODY_LIMITS.auth), async (c) => {
    const caller = await resolveRunnerCaller(c, deps);
    const input = await parseJsonBody(c, FailClipJobRequestSchema);
    const job = await deps.clipJobRepo.failJob({
      onlineTtlMs: deps.schedulerConfig.deviceOnlineTtlMs,
      jobId: c.req.param('jobId'),
      caller,
      leaseId: input.leaseId,
      errorCode: input.errorCode,
      failedStage: input.failedStage,
      errorMessage: input.errorMessage,
      now: deps.clock(),
    });
    return okEnvelope(c, { job }, 200);
  });

  return router;
}
