import type { LlmStreamProgress } from '@clipopo/core';

export interface ParsedLlmResponse {
  readonly content: string;
  readonly reasoning: string;
  readonly model: string;
  readonly finishReason: string;
}

export function extractMessageText(content: unknown): string {
  if (typeof content === 'string') {
    return content.trim();
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content as readonly unknown[]) {
      if (part && typeof part === 'object') {
        const text = (part as { readonly text?: unknown }).text;
        if (typeof text === 'string' && text.trim()) {
          parts.push(text.trim());
        }
      }
    }
    return parts.join('\n').trim();
  }
  return '';
}

function extractDeltaText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const part of value as readonly unknown[]) {
      if (part && typeof part === 'object') {
        const text = (part as { readonly text?: unknown }).text;
        if (typeof text === 'string') {
          parts.push(text);
        }
      }
    }
    return parts.join('');
  }
  return '';
}

export async function readOpenAiSseResponse(
  resp: Response,
  options: {
    readonly fallbackModel: string;
    readonly onActivity: () => void;
    readonly onStreamProgress?: (progress: LlmStreamProgress) => void;
  },
): Promise<ParsedLlmResponse> {
  const body = resp.body as ReadableStream<Uint8Array> | null;
  const reader = body?.getReader();
  if (!reader) {
    return { content: '', reasoning: '', model: options.fallbackModel, finishReason: '' };
  }

  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let content = '';
  let reasoning = '';
  let model = options.fallbackModel;
  let finishReason = '';
  let lastPhase: 'thinking' | 'writing' | null = null;
  let lastEmittedChars = 0;
  let lastEmitAt = 0;

  const emitProgress = (force: boolean): void => {
    if (!options.onStreamProgress) return;
    const totalChars = content.length + reasoning.length;
    if (totalChars === 0) return;
    const phase: 'thinking' | 'writing' = content.length > 0 ? 'writing' : 'thinking';
    const now = Date.now();
    if (
      force ||
      phase !== lastPhase ||
      totalChars - lastEmittedChars >= 80 ||
      now - lastEmitAt >= 400
    ) {
      lastPhase = phase;
      lastEmittedChars = totalChars;
      lastEmitAt = now;
      options.onStreamProgress({
        phase,
        contentChars: content.length,
        reasoningChars: reasoning.length,
      });
    }
  };

  const processLine = (rawLine: string): boolean => {
    const line = rawLine.trim();
    if (!line || line.startsWith(':') || !line.startsWith('data:')) {
      return false;
    }
    const payload = line.slice(5).trim();
    if (!payload) return false;
    if (payload === '[DONE]') return true;

    let chunk: {
      readonly model?: unknown;
      readonly choices?: readonly {
        readonly finish_reason?: unknown;
        readonly delta?: {
          readonly content?: unknown;
          readonly reasoning_content?: unknown;
          readonly reasoning?: unknown;
        };
      }[];
    };
    try {
      chunk = JSON.parse(payload) as typeof chunk;
    } catch {
      return false;
    }

    if (typeof chunk.model === 'string' && chunk.model) {
      model = chunk.model;
    }
    const choice = chunk.choices?.[0];
    if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
      finishReason = choice.finish_reason;
    }
    const delta = choice?.delta;
    if (!delta) return false;

    const reasoningPart =
      extractDeltaText(delta.reasoning_content) || extractDeltaText(delta.reasoning);
    if (reasoningPart) {
      reasoning += reasoningPart;
    }
    const contentPart = extractDeltaText(delta.content);
    if (contentPart) {
      content += contentPart;
    }
    emitProgress(false);
    return false;
  };

  try {
    let doneReading = false;
    while (!doneReading) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      options.onActivity();
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (processLine(line)) {
          doneReading = true;
          break;
        }
      }
    }
    if (!doneReading && buffer.trim()) {
      processLine(buffer);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  emitProgress(true);
  return {
    content: content.trim(),
    reasoning: reasoning.trim(),
    model,
    finishReason,
  };
}
