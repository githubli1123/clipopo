import {
  createAppError,
  err,
  formatVideoTimestamp,
  ok,
  type AppError,
  type Result,
  type VideoNoteStyle,
  type VideoTranscriptSegment,
} from '@clipopo/shared';
import type { AbortSignalLike, LlmPort } from '../ports.js';

export const DEFAULT_TRANSCRIPT_CHUNK_CHARS = 32_000;
export const DEFAULT_LLM_IDLE_TIMEOUT_MS = 90_000;
const MIN_CHUNK_CHARS = 200;

export function computeLlmSummaryTimeoutMs(promptChars: number): number {
  const chars = Number.isFinite(promptChars) && promptChars > 0 ? promptChars : 0;
  return Math.min(600_000, Math.max(180_000, 180_000 + Math.ceil(chars / 1000) * 10_000));
}

export function computeAsrTimeoutMs(durationSec?: number): number {
  if (durationSec === undefined || !Number.isFinite(durationSec) || durationSec <= 0) {
    return 10 * 60_000;
  }
  return Math.min(30 * 60_000, Math.max(180_000, Math.round(durationSec * 500 + 180_000)));
}

export interface SummarizeProgressInfo {
  readonly phase: 'single' | 'chunk' | 'merge';
  readonly current: number;
  readonly total: number;
  readonly streamPhase?: 'thinking' | 'writing';
  readonly contentChars?: number;
  readonly reasoningChars?: number;
}

export interface SummarizeVideoTranscriptInput {
  readonly title: string;
  readonly segments: readonly VideoTranscriptSegment[];
  readonly style: VideoNoteStyle;
  readonly includeScreenshots: boolean;
  readonly hasTimestamps?: boolean;
  readonly maxCharsPerChunk?: number;
  readonly model?: string;
  readonly signal?: AbortSignalLike;
  readonly onProgress?: (info: SummarizeProgressInfo) => void;
}

export interface SummarizeVideoTranscriptOutput {
  readonly markdown: string;
  readonly model: string;
  readonly chunkCount: number;
}

function styleInstructions(style: VideoNoteStyle): string {
  switch (style) {
    case 'concise':
      return '风格要求（精简）：聚焦高密度核心信息，每个章节用简短要点提炼，避免冗长复述。';
    case 'detailed':
      return '风格要求（详尽）：保留关键论据、具体案例、操作步骤、数据与细节差异，形成完整可复查的知识笔记。';
    case 'timeline':
      return '风格要求（时间轴）：严格按视频推进脉络拆解章节，梳理每一阶段的核心主题与转折点。';
  }
}

function buildSystemPrompt(
  style: VideoNoteStyle,
  includeScreenshots: boolean,
  hasTimestamps: boolean,
): string {
  const timestampRule = hasTimestamps
    ? '- 关键观点或章节请附上标准 Markdown 时间戳锚点链接，格式为 `[MM:SS](#t=秒数)`（例如 `[01:23](#t=83)`，`#t=` 后必须为整数秒）。'
    : '- 本字幕没有逐句时间戳，严禁编造或输出任何 `[MM:SS](#t=...)` 时间戳链接。';
  const screenshotRule =
    hasTimestamps && includeScreenshots
      ? '- 在画面信息关键的转折处（如PPT、代码、图表、演示操作），可单独一行插入 `[Screenshot-MM:SS]`（或 `[Screenshot-HH:MM:SS]`）用于后续自动抽帧。'
      : '- 不要输出任何 `[Screenshot-...]` 截图标记。';

  return [
    '你是一名专业的视频知识笔记整理助手，负责将视频字幕/转写文本整理为结构清晰的中文 Markdown 文档。',
    '- 默认使用流畅、准确的简体中文输出；如果原字幕是外语，请翻译总结为中文，并保留关键专业术语、产品名或专有名词原文。',
    styleInstructions(style),
    '- 请按以下固定结构组织输出：\n  ## 一句话核心摘要\n  （用 1~2 句话概括视频核心结论或价值）\n\n  ## 核心要点与章节详解\n  （使用 ### 小标题或有序列表分条展开）\n\n  ## 关键结论与行动项\n  （提炼可复用的结论、要点清单或下一步行动）',
    timestampRule,
    screenshotRule,
    '- 直接输出 Markdown 正文，不要用 ```markdown 代码块包裹整篇内容，也不要臆测字幕中未出现的内容。',
  ].join('\n');
}

export function chunkTranscriptSegments(
  segments: readonly VideoTranscriptSegment[],
  maxCharsPerChunk = DEFAULT_TRANSCRIPT_CHUNK_CHARS,
  hasTimestamps = true,
): string[] {
  const limit = Math.max(MIN_CHUNK_CHARS, Math.floor(maxCharsPerChunk));
  const chunks: string[] = [];
  let current = '';

  const pushChunk = (text: string): void => {
    if (text.length > 0) {
      chunks.push(text);
    }
  };

  for (const seg of segments) {
    const cleanText = seg.text.trim();
    if (!cleanText) {
      continue;
    }
    const line = hasTimestamps ? `[${formatVideoTimestamp(seg.startSec)}] ${cleanText}` : cleanText;
    if (line.length > limit) {
      if (current) {
        pushChunk(current);
        current = '';
      }
      for (let offset = 0; offset < line.length; offset += limit) {
        pushChunk(line.slice(offset, offset + limit));
      }
      continue;
    }

    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > limit) {
      pushChunk(current);
      current = line;
    } else {
      current = candidate;
    }
  }

  pushChunk(current);
  return chunks;
}

export async function summarizeVideoTranscript(
  llm: LlmPort,
  input: SummarizeVideoTranscriptInput,
): Promise<Result<SummarizeVideoTranscriptOutput, AppError>> {
  const hasTimestamps = input.hasTimestamps ?? true;
  const chunks = chunkTranscriptSegments(input.segments, input.maxCharsPerChunk, hasTimestamps);
  if (chunks.length === 0) {
    return err(
      createAppError('INVALID_INPUT', 'Transcript has no content to summarize', {
        retryable: false,
      }),
    );
  }

  const systemPrompt = buildSystemPrompt(input.style, input.includeScreenshots, hasTimestamps);
  const title = input.title.trim() || '视频';
  const signalOpt = input.signal ? { signal: input.signal } : {};
  const callLlm = (
    phase: SummarizeProgressInfo['phase'],
    current: number,
    total: number,
    userPrompt: string,
  ) => {
    input.onProgress?.({ phase, current, total });
    return llm.complete({
      systemPrompt,
      userPrompt,
      ...(input.model ? { model: input.model } : {}),
      stream: true,
      timeoutMs: computeLlmSummaryTimeoutMs(systemPrompt.length + userPrompt.length),
      idleTimeoutMs: DEFAULT_LLM_IDLE_TIMEOUT_MS,
      ...signalOpt,
      onStreamProgress: (p) => {
        input.onProgress?.({
          phase,
          current,
          total,
          streamPhase: p.phase,
          contentChars: p.contentChars,
          reasoningChars: p.reasoningChars,
        });
      },
    });
  };

  if (chunks.length === 1) {
    if (input.signal?.aborted) {
      return err(createAppError('FORBIDDEN', 'AI 总结已取消', { retryable: true }));
    }
    const single = await callLlm(
      'single',
      1,
      1,
      `视频标题：${title}\n\n字幕文本：\n${chunks[0] ?? ''}`,
    );
    if (!single.ok) {
      return single;
    }
    return ok({
      markdown: single.value.content.trim(),
      model: single.value.model,
      chunkCount: 1,
    });
  }

  const partials: string[] = [];
  for (let i = 0; i < chunks.length; i++) {
    if (input.signal?.aborted) {
      return err(createAppError('FORBIDDEN', 'AI 总结已取消', { retryable: true }));
    }
    const partRes = await callLlm(
      'chunk',
      i + 1,
      chunks.length,
      `视频标题：${title}\n第 ${String(i + 1)} / ${String(chunks.length)} 段字幕：\n\n${chunks[i] ?? ''}`,
    );
    if (!partRes.ok) {
      return partRes;
    }
    partials.push(`### 分段 ${String(i + 1)}\n\n${partRes.value.content.trim()}`);
  }

  if (input.signal?.aborted) {
    return err(createAppError('FORBIDDEN', 'AI 总结已取消', { retryable: true }));
  }
  const merged = await callLlm(
    'merge',
    chunks.length,
    chunks.length,
    `视频标题：${title}\n\n请将以下按顺序生成的分段笔记去重合并为一篇完整连贯的中文 Markdown 总结，严格保持既定结构：\n\n${partials.join('\n\n')}`,
  );
  if (!merged.ok) {
    return merged;
  }

  return ok({
    markdown: merged.value.content.trim(),
    model: merged.value.model,
    chunkCount: chunks.length,
  });
}
