import { describe, expect, it } from 'vitest';
import { LocalStore } from '../db/local-store.js';
import { VideoTranscriptCache } from './video-transcript-cache.js';

describe('VideoTranscriptCache', () => {
  it('stores, updates, retrieves, and removes cached transcripts in SQLite v3', () => {
    const store = new LocalStore(':memory:');
    try {
      const cache = new VideoTranscriptCache(store.getDatabase());
      expect(cache.get('bilibili:BV1xx:1')).toBeNull();

      cache.set({
        sourceKey: 'bilibili:BV1xx:1',
        sourceType: 'platform_subtitle',
        language: 'zh-CN',
        segments: [{ startSec: 1, endSec: 3, text: 'Hello' }],
      });
      const hit = cache.get('bilibili:BV1xx:1');
      expect(hit?.sourceType).toBe('platform_subtitle');
      expect(hit?.language).toBe('zh-CN');
      expect(hit?.segments).toEqual([{ startSec: 1, endSec: 3, text: 'Hello' }]);

      cache.set({
        sourceKey: 'bilibili:BV1xx:1',
        sourceType: 'asr',
        language: 'zh',
        segments: [{ startSec: 0, endSec: 5, text: 'Updated' }],
      });
      expect(cache.get('bilibili:BV1xx:1')?.segments[0]?.text).toBe('Updated');

      cache.remove('bilibili:BV1xx:1');
      expect(cache.get('bilibili:BV1xx:1')).toBeNull();
    } finally {
      store.close();
    }
  });
});
