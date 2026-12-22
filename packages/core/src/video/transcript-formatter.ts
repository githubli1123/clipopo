import {
  formatVideoTimestamp,
  formatVideoTimestampLink,
  type VideoTranscriptSegment,
  type VideoTranscriptSource,
} from '@clipopo/shared';

export interface OfflineVideoNoteInput {
  readonly title?: string;
  readonly mediaId?: string;
  readonly durationSec?: number;
  readonly sourceUrl?: string | null;
  readonly transcriptSource: VideoTranscriptSource;
  readonly segments: readonly VideoTranscriptSegment[];
  readonly diagnostic?: string;
  readonly summaryDiagnostic?: string;
  readonly groupIntervalSec?: number;
}

export interface EmbeddedVideoDetailsInput {
  readonly title: string;
  readonly summaryMd?: string;
  readonly segments?: readonly VideoTranscriptSegment[];
  readonly groupIntervalSec?: number;
}

function sourceLabel(source: VideoTranscriptSource): string {
  switch (source) {
    case 'platform_subtitle':
      return '平台字幕';
    case 'asr':
      return '语音转写';
    case 'none':
      return '暂无字幕';
  }
}

function escapeSummaryTitle(raw: string): string {
  return raw.replace(/</g, '&lt;').replace(/>/g, '&gt;').trim() || '视频';
}

function formatGroupedTranscript(
  segments: readonly VideoTranscriptSegment[],
  groupIntervalSec: number,
): string[] {
  const interval =
    Number.isFinite(groupIntervalSec) && groupIntervalSec > 0 ? groupIntervalSec : 60;
  const normalized = segments
    .map((seg) => ({
      startSec: Number.isFinite(seg.startSec) && seg.startSec >= 0 ? seg.startSec : 0,
      text: seg.text.trim(),
    }))
    .filter((seg) => seg.text.length > 0)
    .sort((a, b) => a.startSec - b.startSec);

  if (normalized.length === 0) {
    return [];
  }

  const lines: string[] = [];
  let groupStart = normalized[0]?.startSec ?? 0;
  let bucketIdx = Math.floor(groupStart / interval);
  let texts: string[] = [];

  const flush = (): void => {
    if (texts.length === 0) return;
    lines.push(`${formatVideoTimestampLink(groupStart)} ${texts.join(' ')}`);
    texts = [];
  };

  for (const seg of normalized) {
    const segBucket = Math.floor(seg.startSec / interval);
    if (segBucket !== bucketIdx && texts.length > 0) {
      flush();
      groupStart = seg.startSec;
      bucketIdx = segBucket;
    }
    texts.push(seg.text);
  }
  flush();

  return lines;
}

export function hasRealTranscriptTimestamps(segments: readonly VideoTranscriptSegment[]): boolean {
  return segments.some((s) => s.startSec > 0 || s.endSec > 0) || segments.length > 1;
}

function formatPlainTranscript(segments: readonly VideoTranscriptSegment[]): string[] {
  return segments.map((seg) => seg.text.trim()).filter((text) => text.length > 0);
}

export function buildCollapsibleTranscriptDetails(
  segments: readonly VideoTranscriptSegment[],
  groupIntervalSec = 60,
): string {
  const cleaned = segments.filter((seg) => seg.text.trim().length > 0);
  if (cleaned.length === 0) {
    return '';
  }
  const lines = hasRealTranscriptTimestamps(cleaned)
    ? formatGroupedTranscript(cleaned, groupIntervalSec)
    : formatPlainTranscript(cleaned);
  if (lines.length === 0) {
    return '';
  }
  return `<details>\n<summary>原始字幕与时间轴（共 ${String(cleaned.length)} 段）</summary>\n\n${lines.join('\n\n')}\n\n</details>`;
}

export function buildOfflineVideoNoteMarkdown(input: OfflineVideoNoteInput): string {
  const blocks: string[] = [];
  const label = input.title?.trim() || '视频';

  if (input.mediaId?.trim()) {
    blocks.push(`![${label}](media://${input.mediaId.trim()})`);
  }

  const metaParts: string[] = [];
  if (
    input.durationSec !== undefined &&
    Number.isFinite(input.durationSec) &&
    input.durationSec > 0
  ) {
    metaParts.push(`时长：${formatVideoTimestamp(input.durationSec)}`);
  }
  metaParts.push(`转写来源：${sourceLabel(input.transcriptSource)}`);
  if (input.sourceUrl?.trim()) {
    metaParts.push(`来源：[原链接](${input.sourceUrl.trim()})`);
  }
  const transcriptLines = hasRealTranscriptTimestamps(input.segments)
    ? formatGroupedTranscript(input.segments, input.groupIntervalSec ?? 60)
    : formatPlainTranscript(input.segments);
  const summaryNote = input.summaryDiagnostic?.trim();
  if (summaryNote && transcriptLines.length > 0) {
    metaParts.push(`AI 总结未完成：${summaryNote}（已保留完整字幕，可点击重新生成）`);
  }
  blocks.push(metaParts.map((p) => `> ${p}`).join('\n'));

  if (transcriptLines.length === 0) {
    const reason = input.diagnostic?.trim();
    const emptyText = reason
      ? `暂无可用字幕或转写内容。（原因：${reason}）`
      : '暂无可用字幕或转写内容。';
    blocks.push(`## 字幕与时间轴\n\n${emptyText}`);
  } else {
    blocks.push(`## 字幕与时间轴\n\n${transcriptLines.join('\n\n')}`);
  }

  return blocks.join('\n\n');
}

export function buildEmbeddedVideoDetailsBlock(input: EmbeddedVideoDetailsInput): string {
  const safeTitle = escapeSummaryTitle(input.title);
  const sections: string[] = [];

  const trimmedSummary = input.summaryMd?.trim();
  if (trimmedSummary) {
    sections.push(trimmedSummary);
  }

  const transcriptLines = input.segments
    ? formatGroupedTranscript(input.segments, input.groupIntervalSec ?? 60)
    : [];
  if (transcriptLines.length > 0) {
    sections.push(`### 时间轴字幕\n\n${transcriptLines.join('\n\n')}`);
  }

  const body = sections.length > 0 ? sections.join('\n\n') : '暂无可用字幕或笔记。';
  return `<details>\n<summary>视频笔记与字幕：${safeTitle}</summary>\n\n${body}\n\n</details>`;
}
