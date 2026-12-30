import { user } from '../sync/test-device.js';
import { describe, expect, it } from 'vitest';
import { LocalStore } from '../db/local-store.js';
import { VideoTranscriptCache } from './video-transcript-cache.js';

describe('VideoTranscriptCache', () => {
  it('stores, updates, retrieves, and removes cached transcripts in SQLite v3', () => {
    const store = new LocalStore(':memory:');
    try {
      store.setAuthSession(user('alice'));
      const cache = new VideoTranscriptCache(store);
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

      cache.set({
        sourceKey: 'k1',
        sourceType: 'asr',
        segments: [{ startSec: 0, endSec: 2, text: '你好' }],
      });
      cache.set({
        sourceKey: 'k2',
        sourceType: 'platform_subtitle',
        segments: [{ startSec: 0, endSec: 2, text: '世界' }],
      });
      const stats = cache.getStats();
      expect(stats.count).toBe(2);
      expect(stats.totalBytes).toBeGreaterThan(0);
      expect(cache.clearAll()).toBe(2);
      expect(cache.getStats()).toEqual({ count: 0, totalBytes: 0 });
    } finally {
      store.close();
    }
  });

  it('isolates captions and cache management by account and server, ignoring unowned captions', () => {
    const store = new LocalStore(':memory:');
    const sourceKey = 'youtube:video';
    const segments = [{ startSec: 1, endSec: 3, text: '仅限原账号' }];
    try {
      const cache = new VideoTranscriptCache(store, { maxEntries: 1 });
      store
        .getDatabase()
        .prepare('INSERT INTO video_transcript_cache VALUES (?,?,?,?,?)')
        .run(
          sourceKey,
          'platform_subtitle',
          null,
          JSON.stringify(segments),
          new Date().toISOString(),
        );
      store.setAuthSession(user('alice'));
      expect(cache.get(sourceKey)).toBeNull();
      cache.set({ sourceKey, sourceType: 'platform_subtitle', segments });
      store.setAuthSession(user('bob'));
      expect(cache.get(sourceKey)).toBeNull();
      expect(cache.getStats().count).toBe(0);
      cache.set({
        sourceKey,
        sourceType: 'platform_subtitle',
        segments: [{ startSec: 2, endSec: 4, text: '另一个账号' }],
      });
      expect(cache.clearAll()).toBe(1);
      store.setAuthSession({ ...user('alice'), serverUrl: 'https://other.example.com' });
      expect(cache.get(sourceKey)).toBeNull();
      expect(cache.clearAll()).toBe(0);
      store.setAuthSession(user('alice'));
      expect(cache.get(sourceKey)?.segments).toEqual(segments);
      store.setAuthSession(null);
      expect(() => cache.get(sourceKey)).toThrow();
    } finally {
      store.close();
    }
  });

  it('evicts entries past TTL and caps cache size to maxEntries', () => {
    const store = new LocalStore(':memory:');
    try {
      store.setAuthSession(user('alice'));
      let nowMs = Date.parse('2026-12-01T00:00:00.000Z');
      const cache = new VideoTranscriptCache(store, {
        maxEntries: 2,
        ttlMs: 1000,
        now: () => nowMs,
      });

      cache.set({
        sourceKey: 'e1',
        sourceType: 'asr',
        segments: [{ startSec: 0, endSec: 1, text: '1' }],
      });
      nowMs += 100;
      cache.set({
        sourceKey: 'e2',
        sourceType: 'asr',
        segments: [{ startSec: 0, endSec: 1, text: '2' }],
      });
      nowMs += 100;
      cache.set({
        sourceKey: 'e3',
        sourceType: 'asr',
        segments: [{ startSec: 0, endSec: 1, text: '3' }],
      });

      // e1 evicted due to maxEntries=2
      expect(cache.get('e1')).toBeNull();
      expect(cache.get('e2')).not.toBeNull();
      expect(cache.get('e3')).not.toBeNull();

      // Advance past TTL -> e2 and e3 expire
      nowMs += 2000;
      expect(cache.get('e2')).toBeNull();
      expect(cache.get('e3')).toBeNull();
      expect(cache.getStats().count).toBe(0);
    } finally {
      store.close();
    }
  });
});
