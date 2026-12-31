import { describe, expect, it } from 'vitest';
import {
  AckEnvelopeSchema,
  BlobsIngestImageInputSchema,
  BlobsIngestImageResultSchema,
  ClientErrorReportSchema,
  ClipProgressEventSchema,
  ClipEnqueueInputSchema,
  DocsCreateNoteInputSchema,
  DocsUpdateInputSchema,
  ExportMarkdownInputSchema,
  VideoEnqueueUrlsInputSchema,
  VideoEnqueueLocalInputSchema,
  VideoUpdateSettingsInputSchema,
  VideoRegenerateNoteInputSchema,
  IPC_CHANNELS,
  MAX_INGEST_IMAGE_BYTES,
  parseAckEnvelope,
} from './ipc.js';

describe('desktop IPC contracts', () => {
  it('accepts ordinary exports and rejects obsolete scopes', () => {
    expect(ExportMarkdownInputSchema.safeParse({}).success).toBe(true);
    expect(ExportMarkdownInputSchema.safeParse({ scope: 'legacy' }).success).toBe(false);
  });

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

  it('validates ClipEnqueueInputSchema and DocsCreateNoteInputSchema', () => {
    expect(IPC_CHANNELS.CLIP_ENQUEUE).toBe('clipopo:clip:enqueue');
    const urls = ['https://zhuanlan.zhihu.com/p/1'];
    expect(ClipEnqueueInputSchema.parse({ urls, saveAsNew: true })).toEqual({
      urls,
      saveAsNew: true,
    });
    for (const input of [
      { urls: ['javascript:alert(1)'] },
      { urls, syncPolicy: 'local_only' },
      { urls, saveAsNew: true, overwriteDocId: 'doc' },
      { urls: [...urls, ...urls], overwriteDocId: 'doc' },
    ]) {
      expect(ClipEnqueueInputSchema.safeParse(input).success).toBe(false);
    }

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

  it('rejects retired private-write requests instead of turning them into cloud writes', () => {
    const legacy = { syncPolicy: 'local_only' };
    expect(DocsCreateNoteInputSchema.safeParse({ ...legacy, title: 'Draft' }).success).toBe(false);
    expect(DocsUpdateInputSchema.safeParse({ ...legacy, id: 'a', tags: [] }).success).toBe(false);
    expect(
      VideoEnqueueLocalInputSchema.safeParse({ ...legacy, filePaths: ['a.mp4'] }).success,
    ).toBe(false);
    expect(
      VideoEnqueueUrlsInputSchema.safeParse({ ...legacy, urls: ['https://example.org/movie'] })
        .success,
    ).toBe(false);
  });

  it('exposes capture settings and subtitles without accepting provider credentials', () => {
    expect(VideoUpdateSettingsInputSchema.parse({ proxyUrl: '', toolOverrides: {} })).toEqual({
      proxyUrl: '',
      toolOverrides: {},
    });
    expect(VideoUpdateSettingsInputSchema.safeParse({ aiProviders: {} }).success).toBe(false);
    expect(
      VideoRegenerateNoteInputSchema.safeParse({ docId: 'a', reparseMode: 'summary_only' }).success,
    ).toBe(false);
    expect(
      VideoRegenerateNoteInputSchema.safeParse({ docId: 'a', reparseMode: 'subtitles_only' })
        .success,
    ).toBe(true);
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
