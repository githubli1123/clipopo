import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type {
  AsrPort,
  AsrTranscriptionRequest,
  AsrTranscriptionResponse,
  LlmCompletionRequest,
  LlmCompletionResponse,
  LlmPort,
} from '@clipopo/core';
import {
  createAppError,
  err,
  ok,
  type AppError,
  type Result,
  type VideoTranscriptSegment,
} from '@clipopo/shared';

export interface OpenAiLlmConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly temperature?: number;
}

import type { AsrProtocol } from '../../shared/video-ipc-schemas.js';

export interface OpenAiAsrConfig {
  readonly protocol?: AsrProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly language?: string;
}

export interface ConnectionTestSuccess {
  readonly model: string;
  readonly latencyMs: number;
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function mapHttpError(status: number, bodyText: string, label: string): AppError {
  const detail = bodyText.trim().slice(0, 200);
  if (status === 401 || status === 403) {
    return createAppError('UNAUTHORIZED', `${label} 认证失败 (HTTP ${String(status)})`, {
      retryable: false,
    });
  }
  if (status === 429) {
    return createAppError('RATE_LIMITED', `${label} 请求限流 (HTTP 429)`, { retryable: true });
  }
  return createAppError(
    'INTERNAL_ERROR',
    `${label} 请求失败 (HTTP ${String(status)})${detail ? `: ${detail}` : ''}`,
    { retryable: status >= 500 },
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractMessageText(content: unknown): string {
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

export class OpenAiCompatibleLlmAdapter implements LlmPort {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly config: OpenAiLlmConfig,
    fetchImpl?: typeof fetch,
  ) {
    this.fetchImpl = fetchImpl ?? fetch;
  }

  async complete(request: LlmCompletionRequest): Promise<Result<LlmCompletionResponse, AppError>> {
    const baseUrl = normalizeBaseUrl(this.config.baseUrl);
    const model = request.model?.trim() || this.config.model.trim();
    if (!baseUrl || !this.config.apiKey.trim() || !model) {
      return err(createAppError('INVALID_INPUT', 'LLM 配置不完整', { retryable: false }));
    }

    const endpoint = `${baseUrl}/chat/completions`;
    let includeTemperature = this.config.temperature !== undefined;
    let includeMaxTokens = Boolean(request.maxTokens);

    for (let attempt = 0; attempt < 3; attempt++) {
      const payload: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: request.systemPrompt },
          { role: 'user', content: request.userPrompt },
        ],
        ...(includeTemperature ? { temperature: this.config.temperature } : {}),
        ...(includeMaxTokens && request.maxTokens ? { max_tokens: request.maxTokens } : {}),
      };

      try {
        const resp = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.apiKey.trim()}`,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(120_000),
        });

        if (resp.ok) {
          const data = (await resp.json()) as {
            readonly choices?: readonly {
              readonly finish_reason?: unknown;
              readonly message?: {
                readonly content?: unknown;
                readonly reasoning_content?: unknown;
              };
            }[];
            readonly model?: unknown;
          };
          const choice = data.choices?.[0];
          const text = extractMessageText(choice?.message?.content);
          const reasoning =
            typeof choice?.message?.reasoning_content === 'string'
              ? choice.message.reasoning_content.trim()
              : '';
          if (!text && reasoning && includeMaxTokens && choice?.finish_reason === 'length') {
            includeMaxTokens = false;
            continue;
          }
          if (!text) {
            return err(
              createAppError(
                'INTERNAL_ERROR',
                reasoning ? 'LLM 思考过程耗尽输出预算，正文字段为空' : 'LLM 返回空内容',
                { retryable: false },
              ),
            );
          }
          return ok({
            content: text,
            model: typeof data.model === 'string' && data.model ? data.model : model,
          });
        }

        const bodyText = await resp.text().catch(() => '');
        if (resp.status === 400 && includeTemperature && /temperature/i.test(bodyText)) {
          includeTemperature = false;
          continue;
        }
        const mapped = mapHttpError(resp.status, bodyText, 'LLM');
        if (mapped.retryable && attempt < 2) {
          await sleep(400 * (attempt + 1));
          continue;
        }
        return err(mapped);
      } catch (error: unknown) {
        if (attempt < 2) {
          await sleep(400 * (attempt + 1));
          continue;
        }
        return err(
          createAppError(
            'INTERNAL_ERROR',
            error instanceof Error ? error.message : 'LLM 网络请求失败',
            { retryable: true, cause: error },
          ),
        );
      }
    }

    return err(createAppError('INTERNAL_ERROR', 'LLM 请求重试耗尽', { retryable: true }));
  }

  async testConnection(): Promise<Result<ConnectionTestSuccess, AppError>> {
    const start = Date.now();
    const res = await this.complete({
      systemPrompt: 'Reply with OK.',
      userPrompt: 'ping',
    });
    if (!res.ok) {
      return res;
    }
    return ok({ model: res.value.model, latencyMs: Date.now() - start });
  }
}

export class OpenAiCompatibleAsrAdapter implements AsrPort {
  readonly maxSingleFileBytes = 20 * 1024 * 1024;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly config: OpenAiAsrConfig,
    fetchImpl?: typeof fetch,
  ) {
    this.fetchImpl = fetchImpl ?? fetch;
  }

  async transcribe(
    request: AsrTranscriptionRequest,
  ): Promise<Result<AsrTranscriptionResponse, AppError>> {
    const baseUrl = normalizeBaseUrl(this.config.baseUrl);
    const model = request.model?.trim() || this.config.model.trim();
    if (!baseUrl || !this.config.apiKey.trim() || !model) {
      return err(createAppError('INVALID_INPUT', 'ASR 配置不完整', { retryable: false }));
    }

    try {
      const buf = await readFile(request.audioFilePath);
      const blob = new Blob([new Uint8Array(buf)], { type: request.mimeType ?? 'audio/mpeg' });
      const fileName = basename(request.audioFilePath);
      const language = request.language?.trim() || this.config.language?.trim();
      const postTranscription = (includeOptionalFields: boolean): Promise<Response> => {
        const form = new FormData();
        form.append('file', blob, fileName);
        form.append('model', model);
        if (includeOptionalFields) {
          form.append('response_format', 'verbose_json');
          if (language) {
            form.append('language', language);
          }
        }
        return this.fetchImpl(`${baseUrl}/audio/transcriptions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.config.apiKey.trim()}` },
          body: form,
          signal: AbortSignal.timeout(10 * 60_000),
        });
      };

      let resp = await postTranscription(true);
      if (resp.status === 400) {
        resp = await postTranscription(false);
      }
      if (!resp.ok) {
        const bodyText = await resp.text().catch(() => '');
        return err(mapHttpError(resp.status, bodyText, 'ASR'));
      }

      const data = (await resp.json()) as {
        readonly text?: unknown;
        readonly language?: unknown;
        readonly segments?: readonly unknown[];
      };
      const segments: VideoTranscriptSegment[] = [];
      if (Array.isArray(data.segments)) {
        for (const raw of data.segments) {
          if (!raw || typeof raw !== 'object') continue;
          const seg = raw as {
            readonly start?: unknown;
            readonly end?: unknown;
            readonly text?: unknown;
          };
          const text = typeof seg.text === 'string' ? seg.text.trim() : '';
          if (!text) continue;
          const startSec =
            typeof seg.start === 'number' && Number.isFinite(seg.start)
              ? Math.max(0, seg.start)
              : 0;
          const endSec =
            typeof seg.end === 'number' && Number.isFinite(seg.end)
              ? Math.max(startSec, seg.end)
              : startSec;
          segments.push({ startSec, endSec, text });
        }
      }
      if (segments.length === 0 && typeof data.text === 'string' && data.text.trim()) {
        segments.push({ startSec: 0, endSec: 0, text: data.text.trim() });
      }
      if (segments.length === 0) {
        return err(createAppError('INTERNAL_ERROR', 'ASR 返回空转写结果', { retryable: false }));
      }
      return ok({
        segments,
        ...(typeof data.language === 'string' && data.language ? { language: data.language } : {}),
        model,
      });
    } catch (error: unknown) {
      return err(
        createAppError('INTERNAL_ERROR', error instanceof Error ? error.message : 'ASR 请求失败', {
          retryable: true,
          cause: error,
        }),
      );
    }
  }

  async testConnection(): Promise<Result<ConnectionTestSuccess, AppError>> {
    const baseUrl = normalizeBaseUrl(this.config.baseUrl);
    const model = this.config.model.trim();
    if (!baseUrl || !this.config.apiKey.trim() || !model) {
      return err(createAppError('INVALID_INPUT', 'ASR 配置不完整', { retryable: false }));
    }
    const start = Date.now();
    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array([0])], { type: 'audio/mpeg' }), 'ping.mp3');
      form.append('model', model);
      const resp = await this.fetchImpl(`${baseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.config.apiKey.trim()}` },
        body: form,
        signal: AbortSignal.timeout(15_000),
      });
      if (resp.status === 404 || resp.status === 405) {
        return err(
          createAppError(
            'INVALID_INPUT',
            `该地址不支持 OpenAI 兼容的 /audio/transcriptions 接口 (HTTP ${String(resp.status)})，请使用硅基流动 / Groq / OpenAI Whisper 等兼容服务`,
            { retryable: false },
          ),
        );
      }
      if (resp.status === 401 || resp.status === 403) {
        const bodyText = await resp.text().catch(() => '');
        return err(mapHttpError(resp.status, bodyText, 'ASR'));
      }
      if (
        resp.ok ||
        resp.status === 400 ||
        resp.status === 413 ||
        resp.status === 415 ||
        resp.status === 422
      ) {
        return ok({ model, latencyMs: Date.now() - start });
      }
      const bodyText = await resp.text().catch(() => '');
      return err(mapHttpError(resp.status, bodyText, 'ASR'));
    } catch (error: unknown) {
      return err(
        createAppError(
          'INTERNAL_ERROR',
          error instanceof Error ? error.message : 'ASR 连通性检测失败',
          { retryable: true, cause: error },
        ),
      );
    }
  }
}
