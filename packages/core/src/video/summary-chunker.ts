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
import type { LlmPort } from '../ports.js';

export const DEFAULT_TRANSCRIPT_CHUNK_CHARS = 12_000;
const MIN_CHUNK_CHARS = 200;

export interface SummarizeVideoTranscriptInput {
  readonly title: string;
  readonly segments: readonly VideoTranscriptSegment[];
  readonly style: VideoNoteStyle;
  readonly includeScreenshots: boolean;
  readonly maxCharsPerChunk?: number;
  readonly model?: string;
}

export interface SummarizeVideoTranscriptOutput {
  readonly markdown: string;
  readonly model: string;
  readonly chunkCount: number;
}

function styleInstructions(style: VideoNoteStyle): string {
  switch (style) {
    case 'concise':
      return 'Write a concise structured summary with key takeaways and short bullet points.';
    case 'detailed':
      return 'Write a thorough, well-structured Markdown note preserving concrete details, examples, and nuances.';
    case 'timeline':
      return 'Organize the note strictly as a chronological chapter-by-chapter timeline with key points per segment.';
  }
}

function buildSystemPrompt(style: VideoNoteStyle, includeScreenshots: boolean): string {
  const screenshotRule = includeScreenshots
    ? '- Optionally place `[Screenshot-MM:SS]` (or `[Screenshot-HH:MM:SS]`) on its own line at key visual moments.'
    : '- Do not emit any `[Screenshot-...]` markers.';

  return [
    'You are an assistant that turns timestamped video transcripts into clean Markdown notes.',
    styleInstructions(style),
    '- Preserve timestamp references using standard Markdown anchor links like `[01:23](#t=83)` (total integer seconds in `#t=`).',
    screenshotRule,
    '- Output Markdown directly without wrapping the whole response in a code fence.',
  ].join('\n');
}

export function chunkTranscriptSegments(
  segments: readonly VideoTranscriptSegment[],
  maxCharsPerChunk = DEFAULT_TRANSCRIPT_CHUNK_CHARS,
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
    const line = `[${formatVideoTimestamp(seg.startSec)}] ${cleanText}`;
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
  const chunks = chunkTranscriptSegments(input.segments, input.maxCharsPerChunk);
  if (chunks.length === 0) {
    return err(
      createAppError('INVALID_INPUT', 'Transcript has no content to summarize', {
        retryable: false,
      }),
    );
  }

  const systemPrompt = buildSystemPrompt(input.style, input.includeScreenshots);
  const title = input.title.trim() || 'Video';

  if (chunks.length === 1) {
    const single = await llm.complete({
      systemPrompt,
      userPrompt: `Video title: ${title}\n\nTranscript:\n${chunks[0] ?? ''}`,
      ...(input.model ? { model: input.model } : {}),
    });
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
    const partRes = await llm.complete({
      systemPrompt,
      userPrompt: `Video title: ${title}\nPart ${String(i + 1)} of ${String(chunks.length)}:\n\n${chunks[i] ?? ''}`,
      ...(input.model ? { model: input.model } : {}),
    });
    if (!partRes.ok) {
      return partRes;
    }
    partials.push(`### Part ${String(i + 1)}\n\n${partRes.value.content.trim()}`);
  }

  const merged = await llm.complete({
    systemPrompt,
    userPrompt: `Video title: ${title}\n\nMerge these sequential partial notes into one coherent final Markdown note without duplicating sections:\n\n${partials.join('\n\n')}`,
    ...(input.model ? { model: input.model } : {}),
  });
  if (!merged.ok) {
    return merged;
  }

  return ok({
    markdown: merged.value.content.trim(),
    model: merged.value.model,
    chunkCount: chunks.length,
  });
}
