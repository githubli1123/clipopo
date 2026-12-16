import { describe, expect, it } from 'vitest';
import {
  AckEnvelopeSchema,
  ClientErrorReportSchema,
  ClipProgressEventSchema,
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
});
