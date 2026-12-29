import { ClipTraceRecordSchema } from '@clipopo/shared';
import { describe, expect, it } from 'vitest';
import { buildArticleClipTraceRecord } from './article-trace-builder.js';

const trace = {
  inputUrl: 'https://blog.example.org/post',
  finalUrl: 'https://blog.example.org/post',
  syncPolicyEffective: 'local_only',
  startedAt: '2026-12-29T00:00:00Z',
  startedAtMs: Date.now(),
  canceled: false,
  mediaFailures: [],
  steps: [],
} as const;
const diagnostics = {
  strategy: 'generic' as const,
  mediaReconciliation: {
    candidateCount: 6,
    missing: ['s2', 's5'].map((slotId) => ({
      slotId,
      kind: 'video' as const,
      sourceUrl: 'https://cdn.example.org/demo.mp4?token=secret',
      title: 'Private video',
    })),
  },
};

describe('article media reconciliation', () => {
  it('reports partial loss as extraction degradation without copying media URLs or titles to the trace', () => {
    const record = buildArticleClipTraceRecord({
      ...trace,
      cleanResult: {
        status: 'ok',
        doc: { title: 'Demo' },
        media: [],
        wordCount: 200,
        markdown: 'Body',
        rule: 'defuddle',
        diagnostics,
      },
    });
    expect(ClipTraceRecordSchema.parse(record)).toMatchObject({
      outcome: 'degraded',
      failedStage: 'extracting',
      errorCode: 'MEDIA_SLOTS_MISSING',
      degradedReasons: ['MEDIA_SLOTS_MISSING'],
      errorMessage: '清洗前有 6 个内容媒体，清洗后缺少 2 个（s2、s5）',
    });
    expect(JSON.stringify(record)).not.toMatch(/secret|Private video/);
  });

  it('keeps the original failure alongside missing positions on an empty extraction', () => {
    const record = buildArticleClipTraceRecord({
      ...trace,
      cleanResult: {
        status: 'no_rule',
        domain: 'blog.example.org',
        message: 'Empty article',
        diagnostics: {
          ...diagnostics,
          mediaReconciliation: { candidateCount: 1, missing: [{ slotId: 's1', kind: 'video' }] },
        },
      },
    });
    expect(record.outcome).toBe('failed');
    expect(record.errorCode).toBe('NO_RULE');
    expect(record.errorMessage).toContain('Empty article');
    expect(record.errorMessage).toContain('s1');
  });
});
