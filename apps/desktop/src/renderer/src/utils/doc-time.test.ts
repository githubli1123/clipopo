import { describe, expect, it } from 'vitest';
import {
  classifyDocTimeGroup,
  formatDocFullTime,
  formatDocRelativeTime,
  groupDocsByTime,
} from './doc-time.js';

describe('doc-time utilities', () => {
  const now = new Date(2026, 11, 27, 18, 0, 0);

  it('classifies docs into today, yesterday, last7, and earlier buckets', () => {
    const today = new Date(2026, 11, 27, 9, 30, 0).toISOString();
    const yesterday = new Date(2026, 11, 26, 22, 0, 0).toISOString();
    const fourDaysAgo = new Date(2026, 11, 23, 12, 0, 0).toISOString();
    const tenDaysAgo = new Date(2026, 11, 17, 12, 0, 0).toISOString();

    expect(classifyDocTimeGroup(today, now)).toBe('today');
    expect(classifyDocTimeGroup(yesterday, now)).toBe('yesterday');
    expect(classifyDocTimeGroup(fourDaysAgo, now)).toBe('last7');
    expect(classifyDocTimeGroup(tenDaysAgo, now)).toBe('earlier');
    expect(classifyDocTimeGroup('invalid-date', now)).toBe('earlier');

    const grouped = groupDocsByTime(
      [
        { id: 'old', updatedAt: tenDaysAgo },
        { id: 't1', updatedAt: today },
        { id: 'y1', updatedAt: yesterday },
      ],
      now,
    );
    expect(grouped.map((g) => g.label)).toEqual(['今天', '昨天', '更早']);
    expect(grouped[0]?.items.map((d) => d.id)).toEqual(['t1']);
  });

  it('formats compact relative times and full timestamp', () => {
    expect(formatDocRelativeTime(new Date(2026, 11, 27, 17, 59, 40).toISOString(), now)).toBe(
      '现在',
    );
    expect(formatDocRelativeTime(new Date(2026, 11, 27, 17, 48, 0).toISOString(), now)).toBe(
      '12 分钟',
    );
    expect(formatDocRelativeTime(new Date(2026, 11, 27, 15, 0, 0).toISOString(), now)).toBe(
      '3 小时',
    );
    expect(formatDocRelativeTime(new Date(2026, 11, 26, 10, 0, 0).toISOString(), now)).toBe('昨天');
    expect(formatDocRelativeTime(new Date(2026, 11, 25, 10, 0, 0).toISOString(), now)).toBe('周五');
    expect(formatDocRelativeTime(new Date(2026, 10, 3, 10, 0, 0).toISOString(), now)).toBe(
      '11月3日',
    );
    expect(formatDocRelativeTime(new Date(2025, 0, 5, 10, 0, 0).toISOString(), now)).toBe(
      '2025/1/5',
    );
    expect(formatDocFullTime(new Date(2026, 11, 27, 9, 5, 0).toISOString())).toBe(
      '2026-12-27 09:05',
    );
  });
});
