import type { DatabaseSync } from 'node:sqlite';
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

export class VideoTranscriptCache {
  constructor(private readonly db: DatabaseSync) {}

  get(sourceKey: string): CachedVideoTranscript | null {
    const key = sourceKey.trim();
    if (!key) {
      return null;
    }
    const row = this.db
      .prepare(
        'SELECT source_key, source_type, language, segments_json, created_at FROM video_transcript_cache WHERE source_key = ?',
      )
      .get(key);
    if (!row) {
      return null;
    }
    const rawType = typeof row['source_type'] === 'string' ? row['source_type'] : '';
    const parsedType = VideoTranscriptSourceSchema.safeParse(rawType);
    const rawSegments = typeof row['segments_json'] === 'string' ? row['segments_json'] : '';
    if (!parsedType.success || !rawSegments) {
      return null;
    }
    try {
      const json: unknown = JSON.parse(rawSegments);
      const parsedSegments = SegmentsArraySchema.safeParse(json);
      if (!parsedSegments.success) {
        return null;
      }
      return {
        sourceKey: typeof row['source_key'] === 'string' ? row['source_key'] : key,
        sourceType: parsedType.data,
        language: typeof row['language'] === 'string' ? row['language'] : null,
        segments: parsedSegments.data,
        createdAt: typeof row['created_at'] === 'string' ? row['created_at'] : '',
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
    const now = new Date().toISOString();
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
      .run(key, entry.sourceType, entry.language ?? null, JSON.stringify(entry.segments), now);
  }

  remove(sourceKey: string): void {
    const key = sourceKey.trim();
    if (!key) {
      return;
    }
    this.db.prepare('DELETE FROM video_transcript_cache WHERE source_key = ?').run(key);
  }

  getStats(): { readonly count: number; readonly totalBytes: number } {
    const row = this.db
      .prepare(
        'SELECT COUNT(*) AS cnt, COALESCE(SUM(LENGTH(segments_json)), 0) AS bytes FROM video_transcript_cache',
      )
      .get();
    const count = typeof row?.['cnt'] === 'number' ? row['cnt'] : Number(row?.['cnt'] ?? 0);
    const totalBytes =
      typeof row?.['bytes'] === 'number' ? row['bytes'] : Number(row?.['bytes'] ?? 0);
    return {
      count: Number.isFinite(count) ? count : 0,
      totalBytes: Number.isFinite(totalBytes) ? totalBytes : 0,
    };
  }

  clearAll(): number {
    const result = this.db.prepare('DELETE FROM video_transcript_cache').run();
    return Number(result.changes ?? 0);
  }
}
