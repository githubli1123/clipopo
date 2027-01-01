import { isPlaceholderVideoNoteContent } from '@clipopo/core';
import {
  checkpointStepKey,
  formatBlobUri,
  formatVideoTimestampLink,
  throwAppError,
  type JobAiRequest,
  type JobAiResponse,
  type VideoAnalysisInput,
  type MediaAsset,
} from '@clipopo/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { clipJobCheckpoints, creditLedger, documents } from '../db/schema.js';
import type { DbTransaction } from '../repositories/pg-document-helpers.js';

function safeMarkdown(text: string) {
  return text
    .replace(/(?:clipopo-)?blob:\/\/|media:\/\//gi, '')
    .replace(/!\[/g, '\\![')
    .replaceAll('<', '&lt;');
}
type Result = JobAiResponse['checkpoint'];

function analysisSection(input: VideoAnalysisInput, results: Result[]) {
  if (input.mode === 'frames') return '';
  if (input.mode === 'transcript') {
    const lines = results.flatMap((step, i) => {
      if (step.stepName !== 'transcript') throwAppError('CONFLICT', '缺少分段转写结果。');
      const offset = input.audio[i]!.startSec;
      return step.transcript.map(
        (seg) =>
          formatVideoTimestampLink(seg.startSec + offset) +
          ' ' +
          safeMarkdown(seg.text).replace(/\s+/g, ' '),
      );
    });
    if (!lines.length) throwAppError('INVALID_INPUT', '没有识别到有效语音。');
    return '## 语音转写与时间轴\n\n' + lines.join('\n\n');
  }
  return (
    '## ' +
    (input.mode === 'pro' ? 'Pro' : 'Flash') +
    ' 视频总结\n\n' +
    results
      .map((step) => {
        if (step.stepName !== 'ai_summary') throwAppError('CONFLICT', '缺少图文总结。');
        return safeMarkdown(step.aiSummaryMd);
      })
      .join('\n\n')
  );
}

function frameSection(input: VideoAnalysisInput) {
  const frames = input.frames.map(
    (frame) =>
      formatVideoTimestampLink(frame.startSec) +
      '\n\n![视频原帧](' +
      formatBlobUri(frame.hash) +
      ')',
  );
  return '## 关键帧与时间点\n\n' + frames.join('\n\n');
}

function containsFrames(input: VideoAnalysisInput, content: string) {
  return input.frames.every((f) => content.includes('](' + formatBlobUri(f.hash) + ')'));
}

export function compose(
  input: VideoAnalysisInput,
  results: Result[],
  original: string,
  media: MediaAsset,
) {
  let content = original || '![视频](media://' + media.id + ')';
  if (input.mode === 'transcript') {
    // A generated preview is independent of the empty transcript placeholder.
    const withoutPreview = content.replace(
      /\n## 画面预览\n\n(?:!\[画面预览 [\d:]+\]\((?:clipopo-)?blob:\/\/[a-f0-9]{64}\)\n\n\[[\d:]+\]\(#t=\d+\)\n\n)+(?=## 字幕与时间轴)/,
      '\n',
    );
    const withoutDescription = withoutPreview.replace(
      /\n\n## 原帖说明\n\n> [^\n]*(?:\n> [^\n]*)*$/,
      '',
    );
    if (isPlaceholderVideoNoteContent(withoutDescription))
      content = content
        .replace(/^> 转写来源：暂无字幕$/m, '> 转写来源：语音转写')
        .replace(/^## 字幕与时间轴\n\n暂无可用字幕或转写内容。(?:（原因：[^\n]*）)?$/m, '')
        .trimEnd();
  }
  const section = analysisSection(input, results);
  if (section) content += '\n\n' + section;
  if (input.frames.length && (input.mode === 'frames' || !containsFrames(input, original)))
    content += '\n\n' + frameSection(input);
  if (content.length > 5_000_000) throwAppError('INVALID_INPUT', '内容超过单篇笔记长度限制。');
  return content;
}

export async function savedResult(
  tx: DbTransaction,
  userId: string,
  jobId: string,
  docId: string | null,
  input: VideoAnalysisInput,
  steps: JobAiRequest[],
) {
  const keys = steps.map(checkpointStepKey);
  const rows = keys.length
    ? await tx
        .select({ key: clipJobCheckpoints.stepKey, checkpoint: clipJobCheckpoints.checkpoint })
        .from(clipJobCheckpoints)
        .innerJoin(
          creditLedger,
          and(
            eq(creditLedger.jobId, clipJobCheckpoints.jobId),
            eq(creditLedger.stepKey, clipJobCheckpoints.stepKey),
            eq(creditLedger.state, 'settled'),
          ),
        )
        .where(and(eq(clipJobCheckpoints.jobId, jobId), inArray(clipJobCheckpoints.stepKey, keys)))
    : [];
  const saved = new Map(rows.map((row) => [row.key, row.checkpoint]));
  const results = keys.map((key) => {
    const cp = saved.get(key);
    if (
      !cp ||
      cp.jobId !== jobId ||
      (cp.stepName !== 'transcript' && cp.stepName !== 'ai_summary') ||
      checkpointStepKey(cp) !== key
    )
      throwAppError('CONFLICT', '原分析结果不完整，无法免费恢复。');
    return cp;
  });
  const doc = docId
    ? await tx.query.documents.findFirst({
        columns: { contentMd: true, deletedAt: true },
        where: and(eq(documents.userId, userId), eq(documents.id, docId)),
      })
    : undefined;
  const intact =
    doc &&
    !doc.deletedAt &&
    (input.mode === 'frames'
      ? doc.contentMd.includes(frameSection(input))
      : doc.contentMd.includes(analysisSection(input, results)) &&
        containsFrames(input, doc.contentMd));
  return { intact, results };
}
