import { describe, expect, it } from 'vitest';
import {
  checkpointStepKey,
  ClaimClipJobRequestSchema,
  ClipJobCheckpointSchema,
  ClipJobDtoSchema,
  ClipJobLeaseSchema,
  CompleteClipJobRequestSchema,
  JobAiRequestSchema,
  JobAiResponseSchema,
  JobCreditsSchema,
  ReportClipJobGateRequestSchema,
  SubmitClipJobResultSchema,
  SubmitClipJobSchema,
  SubmitHtmlSnapshotRequestSchema,
  TakeoverClipJobRequestSchema,
} from './index.js';

const url = 'https://example.com/post';
const createdAt = '2026-12-29T08:00:00Z';
const job = {
  id: 'job-1',
  userId: 'user-1',
  url,
  canonicalUrl: url,
  customInstruction: null,
  targetRunner: 'auto',
  pool: 'article',
  docId: null,
  createdAt,
  updatedAt: createdAt,
};

describe('clip jobs', () => {
  it('accepts a share without an AI instruction and leaves scheduling to the server', () => {
    expect(SubmitClipJobSchema.parse({ url })).toEqual({ url, targetRunner: 'auto' });
    expect(SubmitClipJobSchema.safeParse({ url, userId: 'other' }).success).toBe(false);
    expect(SubmitClipJobSchema.safeParse({ url, status: 'completed' }).success).toBe(false);
    expect(SubmitClipJobSchema.safeParse({ url: 'file:///local.html' }).success).toBe(false);
  });

  it('returns a job for accepted submissions and the existing document for re-bookmarks', () => {
    const accepted = { code: 'ACCEPTED', job: { ...job, status: 'queued' } };
    const duplicate = { code: 'DUPLICATE_BOOKMARK', docId: 'doc-1' };
    expect(SubmitClipJobResultSchema.parse(accepted)).toEqual(accepted);
    expect(SubmitClipJobResultSchema.parse(duplicate)).toEqual(duplicate);
  });

  it('keeps explicit instructions and runner choice', () => {
    const input = { url, targetRunner: 'desktop', customInstruction: '解释第二个视频' };
    expect(SubmitClipJobSchema.parse(input)).toEqual(input);
  });

  it('exposes the runner and expiry on active captures without exposing the lease ID', () => {
    const lease = ClipJobLeaseSchema.parse({
      jobId: job.id,
      leaseId: 'lease-1',
      ownerId: 'runner-1',
      expiresAt: '2026-12-29T08:01:00Z',
    });
    const active = ClipJobDtoSchema.parse({ ...job, status: 'capturing', lease });
    expect(active).toHaveProperty('lease', { ownerId: lease.ownerId, expiresAt: lease.expiresAt });
    expect(ClipJobDtoSchema.safeParse({ ...job, status: 'leased' }).success).toBe(false);
  });

  it('allows a restricted stub while waiting, and requires a result or failure reason at completion', () => {
    const stub = { ...job, status: 'waiting_human', docId: 'doc-1' };
    expect(ClipJobDtoSchema.parse(stub)).toEqual(stub);
    expect(ClipJobDtoSchema.safeParse({ ...job, status: 'completed' }).success).toBe(false);
    expect(ClipJobDtoSchema.safeParse({ ...job, status: 'failed' }).success).toBe(false);
    const completed = { ...stub, status: 'completed' };
    expect(ClipJobDtoSchema.parse(completed)).toEqual(completed);
  });
});

describe('clip job checkpoints', () => {
  it('binds paid requests to the same checkpoint and excludes client pricing and provider details', () => {
    const request = {
      stepName: 'ai_summary',
      mediaId: 'm2',
      modelTier: 'flash',
      instruction: '说明这张图',
      imageHashes: ['A'.repeat(64)],
    };
    const valid = JobAiRequestSchema.parse(request);
    expect(valid).toMatchObject({ imageHashes: ['a'.repeat(64)], text: '' });
    const { checkpoint } = JobAiResponseSchema.parse({
      checkpoint: {
        jobId: 'job-1',
        stepName: 'ai_summary',
        mediaId: 'm2',
        aiSummaryMd: '示意图',
      },
    });
    expect(checkpointStepKey(valid)).toEqual(checkpointStepKey(checkpoint));
    for (const props of [
      { imageHashes: [] },
      { model: 'external' },
      { credits: 0 },
      { apiKey: 'client' },
      { mediaId: '' },
    ]) {
      expect(JobAiRequestSchema.safeParse({ ...request, ...props }).success).toBe(false);
    }
    const credits = { estimated: 12, reserved: 9, consumed: 2 };
    expect(JobCreditsSchema.safeParse(credits).success).toBe(false);
    expect(JobCreditsSchema.safeParse({ ...credits, activeService: 'pro' }).success).toBe(true);
    expect(
      JobCreditsSchema.safeParse({ ...credits, activeService: 'pro', consumed: 4 }).success,
    ).toBe(false);
  });

  it('scopes snapshots and manifests to the page', () => {
    const snapshot = { jobId: job.id, stepName: 'html_snapshot', htmlSnapshotKey: 'snapshot-1' };
    expect(checkpointStepKey(ClipJobCheckpointSchema.parse(snapshot))).toBe('html_snapshot');
    expect(ClipJobCheckpointSchema.safeParse({ ...snapshot, mediaId: 'm2' }).success).toBe(false);
    const manifest = { jobId: job.id, stepName: 'media_manifest', mediaManifest: [] };
    expect(checkpointStepKey(ClipJobCheckpointSchema.parse(manifest))).toBe('media_manifest');
  });

  it('identifies the same step across retries and separates videos within one job', () => {
    const transcript = {
      jobId: job.id,
      stepName: 'transcript',
      transcript: [{ startSec: 0, endSec: 1, text: '你好' }],
    };
    expect(ClipJobCheckpointSchema.safeParse(transcript).success).toBe(false);
    const keys = ['m2', 'm5', 'm2'].map((mediaId) =>
      checkpointStepKey(ClipJobCheckpointSchema.parse({ ...transcript, mediaId })),
    );
    expect(keys).toEqual(['transcript:m2', 'transcript:m5', 'transcript:m2']);
  });

  it('requires the artifact corresponding to the named step', () => {
    const audio = { jobId: job.id, stepName: 'audio', mediaId: 'm2', audioBlobKey: 'audio-1' };
    expect(checkpointStepKey(ClipJobCheckpointSchema.parse(audio))).toBe('audio:m2');
    const summary = { jobId: job.id, stepName: 'ai_summary', mediaId: 'm2', aiSummaryMd: '摘要' };
    expect(checkpointStepKey(ClipJobCheckpointSchema.parse(summary))).toBe('ai_summary:m2');
    expect(ClipJobCheckpointSchema.safeParse({ ...audio, stepName: 'ai_summary' }).success).toBe(
      false,
    );
  });

  it('validates multi-device pinning, recapture, runner snapshot, gate, and takeover payloads', () => {
    expect(
      SubmitClipJobSchema.parse({
        url,
        targetRunner: 'desktop',
        targetDeviceId: 'dev-primary',
        overwriteDocId: 'doc-old',
        folderPath: ' 研究 / AI ',
      }),
    ).toEqual({
      url,
      targetRunner: 'desktop',
      targetDeviceId: 'dev-primary',
      overwriteDocId: 'doc-old',
      folderPath: '研究/AI',
    });
    expect(ClaimClipJobRequestSchema.parse({})).toEqual({ pools: ['article'] });
    expect(
      SubmitHtmlSnapshotRequestSchema.parse({
        leaseId: 'lease-1',
        snapshot: { url, html: '<html><body><p>ok</p></body></html>' },
      }).leaseId,
    ).toBe('lease-1');
    expect(
      CompleteClipJobRequestSchema.parse({
        leaseId: 'lease-1',
        mediaUpdates: [{ mediaId: 'm1', status: 'local', blobHash: 'a'.repeat(64) }],
      }).mediaUpdates,
    ).toHaveLength(1);
    expect(
      ReportClipJobGateRequestSchema.parse({
        leaseId: 'lease-1',
        gateReason: 'login_required',
        title: 'Members only',
      }).gateReason,
    ).toBe('login_required');
    expect(TakeoverClipJobRequestSchema.parse({ deviceId: 'dev-2' })).toEqual({
      deviceId: 'dev-2',
    });
  });
});
