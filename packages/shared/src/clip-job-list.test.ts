import { describe, expect, it } from 'vitest';
import {
  ListClipJobsQuerySchema,
  ListClipJobsResponseSchema,
  SubmitClipJobSchema,
} from './clip-job.js';

describe('Account clip jobs', () => {
  const url = 'https://example.org/article';
  it('keeps duplicate detection by default, and separates save-as-new from overwrite', () => {
    expect(SubmitClipJobSchema.parse({ url })).toEqual({ url, targetRunner: 'auto' });
    expect(SubmitClipJobSchema.parse({ url, saveAsNew: true })).toMatchObject({ saveAsNew: true });
    expect(
      SubmitClipJobSchema.safeParse({ url, saveAsNew: true, overwriteDocId: 'doc' }).success,
    ).toBe(false);
  });
  it('bounds each page, allows a final empty page and takes no account from the query', () => {
    expect(ListClipJobsQuerySchema.parse({})).toEqual({ limit: 50 });
    expect(ListClipJobsQuerySchema.parse({ limit: '100', cursor: 'job' })).toEqual({
      limit: 100,
      cursor: 'job',
    });
    for (const query of [{ limit: '0' }, { limit: '101' }, { cursor: '' }, { userId: 'other' }])
      expect(ListClipJobsQuerySchema.safeParse(query).success).toBe(false);
    expect(ListClipJobsResponseSchema.parse({ jobs: [], nextCursor: null })).toEqual({
      jobs: [],
      nextCursor: null,
    });
  });
});
