import { describe, expect, it } from 'vitest';
import {
  AckEnvelopeSchema,
  BlobsIngestImageInputSchema,
  BlobsIngestImageResultSchema,
  ClientErrorReportSchema,
  ClipProgressEventSchema,
  ClipStartInputSchema,
  DocsCreateNoteInputSchema,
  IPC_CHANNELS,
  MAX_INGEST_IMAGE_BYTES,
  parseAckEnvelope,
} from './ipc.js';

describe('desktop IPC contracts', () => {
  it('validates ClientErrorReportSchema and AckEnvelopeSchema', () => {
    const validReport = ClientErrorReportSchema.parse({
      source: 'error-boundary',
      message: 'Renderer crashed',
    });
    expect(validReport.source).toBe('error-boundary');

    const envelope = parseAckEnvelope({
      ok: true,
      traceId: 'trace-123',
      value: { accepted: true },
    });
    expect(envelope.ok).toBe(true);

    expect(() =>
      AckEnvelopeSchema.parse({
        ok: true,
        traceId: 'trace-123',
        value: { accepted: false },
      }),
    ).toThrow();
  });

  it('validates ClipStartInputSchema and DocsCreateNoteInputSchema', () => {
    expect(IPC_CHANNELS.CLIP_START).toBe('clipopo:clip:start');
    const clip = ClipStartInputSchema.parse({ url: 'https://zhuanlan.zhihu.com/p/1' });
    expect(clip.syncPolicy).toBe('inherit');

    const shareClip = ClipStartInputSchema.parse({
      url: '73 甜宝发布了一篇小红书笔记，快来看吧！ https://xhslink.com/o/6q8Lri9pGMr 复制本条信息',
    });
    expect(shareClip.url).toBe('https://xhslink.com/o/6q8Lri9pGMr');

    expect(() => ClipStartInputSchema.parse({ url: 'javascript:alert(1)' })).toThrow();

    const progress = ClipProgressEventSchema.parse({
      stage: 'waiting_user',
      message: '请完成登录',
      gateKind: 'login_wall',
      siteLabel: '小红书',
    });
    expect(progress.stage).toBe('waiting_user');

    const note = DocsCreateNoteInputSchema.parse({ title: 'Quick Idea' });
    expect(note.contentMd).toBe('');
    expect(note.tags).toEqual([]);
  });

  it('validates BlobsIngestImageInputSchema and BlobsIngestImageResultSchema', () => {
    expect(IPC_CHANNELS.BLOBS_INGEST_IMAGE).toBe('clipopo:blobs:ingest-image');

    const valid = BlobsIngestImageInputSchema.parse({
      mimeType: 'image/png',
      bytes: new Uint8Array([137, 80, 78, 71]),
      fileName: 'shot.png',
    });
    expect(valid.mimeType).toBe('image/png');

    expect(() =>
      BlobsIngestImageInputSchema.parse({
        mimeType: 'image/svg+xml',
        bytes: new Uint8Array([60, 115, 118, 103]),
      }),
    ).toThrow();

    expect(() =>
      BlobsIngestImageInputSchema.parse({
        mimeType: 'image/png',
        bytes: new Uint8Array(0),
      }),
    ).toThrow();

    expect(() =>
      BlobsIngestImageInputSchema.parse({
        mimeType: 'image/jpeg',
        bytes: new Uint8Array(MAX_INGEST_IMAGE_BYTES + 1),
      }),
    ).toThrow();

    const result = BlobsIngestImageResultSchema.parse({
      hash: 'a'.repeat(64),
      mimeType: 'image/png',
      byteSize: 4,
    });
    expect(result.byteSize).toBe(4);
  });
});
