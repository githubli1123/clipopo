import { describe, expect, it } from 'vitest';
import {
  AckEnvelopeSchema,
  ClientErrorReportSchema,
  ClipStartInputSchema,
  DocsCreateNoteInputSchema,
  IPC_CHANNELS,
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

    expect(() => ClipStartInputSchema.parse({ url: 'javascript:alert(1)' })).toThrow();

    const note = DocsCreateNoteInputSchema.parse({ title: 'Quick Idea' });
    expect(note.contentMd).toBe('');
    expect(note.tags).toEqual([]);
  });
});
