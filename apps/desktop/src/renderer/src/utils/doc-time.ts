export type DocTimeGroupKey = 'today' | 'yesterday' | 'last7' | 'earlier';

export interface DocTimeGroup<T> {
  readonly key: DocTimeGroupKey;
  readonly label: string;
  readonly items: readonly T[];
}

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

const GROUP_LABELS: Record<DocTimeGroupKey, string> = {
  today: '今天',
  yesterday: '昨天',
  last7: '过去 7 天',
  earlier: '更早',
};

const GROUP_ORDER: readonly DocTimeGroupKey[] = ['today', 'yesterday', 'last7', 'earlier'];

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function parseTimestamp(iso: string): Date | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function classifyDocTimeGroup(iso: string, now: Date = new Date()): DocTimeGroupKey {
  const date = parseTimestamp(iso);
  if (!date) return 'earlier';
  const diffDays = Math.floor((startOfLocalDay(now) - startOfLocalDay(date)) / 86_400_000);
  if (diffDays <= 0) return 'today';
  if (diffDays === 1) return 'yesterday';
  if (diffDays < 7) return 'last7';
  return 'earlier';
}

export function groupDocsByTime<T extends { readonly updatedAt: string }>(
  docs: readonly T[],
  now: Date = new Date(),
): readonly DocTimeGroup<T>[] {
  const buckets: Record<DocTimeGroupKey, T[]> = {
    today: [],
    yesterday: [],
    last7: [],
    earlier: [],
  };
  for (const doc of docs) {
    buckets[classifyDocTimeGroup(doc.updatedAt, now)].push(doc);
  }
  const result: DocTimeGroup<T>[] = [];
  for (const key of GROUP_ORDER) {
    if (buckets[key].length > 0) {
      result.push({ key, label: GROUP_LABELS[key], items: buckets[key] });
    }
  }
  return result;
}

export function formatDocRelativeTime(iso: string, now: Date = new Date()): string {
  const date = parseTimestamp(iso);
  if (!date) return '';
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor((startOfLocalDay(now) - startOfLocalDay(date)) / 86_400_000);

  if (diffDays <= 0) {
    const diffMin = Math.floor(diffMs / 60_000);
    if (diffMin < 1) return '现在';
    if (diffMin < 60) return `${diffMin} 分钟`;
    const diffHour = Math.floor(diffMin / 60);
    return `${diffHour} 小时`;
  }
  if (diffDays === 1) return '昨天';
  if (diffDays < 7) return WEEKDAY_LABELS[date.getDay()] ?? '';
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

export function formatDocFullTime(iso: string): string {
  const date = parseTimestamp(iso);
  if (!date) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
