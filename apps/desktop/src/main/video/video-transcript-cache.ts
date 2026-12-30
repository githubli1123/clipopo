import type { LocalStore } from '../db/local-store.js';
import { documentScope } from '../db/workspace.js';
import {
  VideoTranscriptSegmentSchema,
  VideoTranscriptSourceSchema,
  type VideoTranscriptSegment,
  type VideoTranscriptSource,
} from '@clipopo/shared';
import { z } from 'zod';

const SegmentsArraySchema = z.array(VideoTranscriptSegmentSchema);

export interface CachedVideoTranscript {
  readonly sourceKey: string;
  readonly sourceType: VideoTranscriptSource;
  readonly language: string | null;
  readonly segments: readonly VideoTranscriptSegment[];
  readonly createdAt: string;
}

export const DEFAULT_TRANSCRIPT_CACHE_MAX_ENTRIES = 500;
export const DEFAULT_TRANSCRIPT_CACHE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export interface VideoTranscriptCacheOptions {
  readonly maxEntries?: number;
  readonly ttlMs?: number;
  readonly now?: () => number;
}

export class VideoTranscriptCache {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(
    private readonly store: Pick<LocalStore, 'getDatabase' | 'requireAuthSession'>,
    options?: VideoTranscriptCacheOptions,
  ) {
    this.maxEntries = options?.maxEntries ?? DEFAULT_TRANSCRIPT_CACHE_MAX_ENTRIES;
    this.ttlMs = options?.ttlMs ?? DEFAULT_TRANSCRIPT_CACHE_TTL_MS;
    this.now = options?.now ?? Date.now;
  }

  private get db() {
    return this.store.getDatabase();
  }

  private get prefix(): string {
    return documentScope(this.store.requireAuthSession()) + ':';
  }

  get(sourceKey: string): CachedVideoTranscript | null {
    const key = sourceKey.trim();
    if (!key) {
      return null;
    }
    const row = this.db
      .prepare(
        'SELECT source_type, language, segments_json, created_at FROM video_transcript_cache WHERE source_key = ?',
      )
      .get(this.prefix + key);
    if (!row) {
      return null;
    }
    const rawType = typeof row['source_type'] === 'string' ? row['source_type'] : '';
    const parsedType = VideoTranscriptSourceSchema.safeParse(rawType);
    const rawSegments = typeof row['segments_json'] === 'string' ? row['segments_json'] : '';
    if (!parsedType.success || !rawSegments) {
      return null;
    }
    const createdAt = typeof row['created_at'] === 'string' ? row['created_at'] : '';
    const createdMs = Date.parse(createdAt);
    if (this.ttlMs > 0 && Number.isFinite(createdMs) && this.now() - createdMs > this.ttlMs) {
      this.remove(key);
      return null;
    }
    try {
      const json: unknown = JSON.parse(rawSegments);
      const parsedSegments = SegmentsArraySchema.safeParse(json);
      if (!parsedSegments.success) {
        return null;
      }
      return {
        sourceKey: key,
        sourceType: parsedType.data,
        language: typeof row['language'] === 'string' ? row['language'] : null,
        segments: parsedSegments.data,
        createdAt,
      };
    } catch {
      return null;
    }
  }

  set(entry: {
    readonly sourceKey: string;
    readonly sourceType: VideoTranscriptSource;
    readonly language?: string | null;
    readonly segments: readonly VideoTranscriptSegment[];
  }): void {
    const key = entry.sourceKey.trim();
    if (!key) {
      return;
    }
    const nowIso = new Date(this.now()).toISOString();
    this.db
      .prepare(
        `INSERT INTO video_transcript_cache (source_key, source_type, language, segments_json, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(source_key) DO UPDATE SET
           source_type = excluded.source_type,
           language = excluded.language,
           segments_json = excluded.segments_json,
           created_at = excluded.created_at`,
      )
      .run(
        this.prefix + key,
        entry.sourceType,
        entry.language ?? null,
        JSON.stringify(entry.segments),
        nowIso,
      );
    if (this.ttlMs > 0) {
      const cutoffIso = new Date(this.now() - this.ttlMs).toISOString();
      this.db.prepare('DELETE FROM video_transcript_cache WHERE created_at < ?').run(cutoffIso);
    }
    if (this.maxEntries > 0) {
      this.db
        .prepare(
          `DELETE FROM video_transcript_cache
           WHERE source_key IN (
             SELECT source_key FROM video_transcript_cache WHERE instr(source_key, ?) = 1
             ORDER BY created_at DESC
             LIMIT -1 OFFSET ?
           )`,
        )
        .run(this.prefix, this.maxEntries);
    }
  }

  remove(sourceKey: string): void {
    const key = sourceKey.trim();
    if (!key) {
      return;
    }
    this.db
      .prepare('DELETE FROM video_transcript_cache WHERE source_key = ?')
      .run(this.prefix + key);
  }

  getStats(): { readonly count: number; readonly totalBytes: number } {
    const row = this.db
      .prepare(
        'SELECT COUNT(*) AS cnt, COALESCE(SUM(LENGTH(segments_json)), 0) AS bytes FROM video_transcript_cache WHERE instr(source_key, ?) = 1',
      )
      .get(this.prefix);
    const count = typeof row?.['cnt'] === 'number' ? row['cnt'] : Number(row?.['cnt'] ?? 0);
    const totalBytes =
      typeof row?.['bytes'] === 'number' ? row['bytes'] : Number(row?.['bytes'] ?? 0);
    return {
      count: Number.isFinite(count) ? count : 0,
      totalBytes: Number.isFinite(totalBytes) ? totalBytes : 0,
    };
  }

  clearAll(): number {
    const result = this.db
      .prepare('DELETE FROM video_transcript_cache WHERE instr(source_key, ?) = 1')
      .run(this.prefix);
    return Number(result.changes ?? 0);
  }
}
