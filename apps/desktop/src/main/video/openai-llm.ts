import type {
  LlmCompletionRequest,
  LlmCompletionResponse,
  LlmPort,
  LoggerPort,
} from '@clipopo/core';
import { createAppError, err, ok, type AppError, type Result } from '@clipopo/shared';
import { extractMessageText, readOpenAiSseResponse, type ParsedLlmResponse } from './openai-sse.js';

export const DEFAULT_LLM_TIMEOUT_MS = 300_000;
const DEFAULT_IDLE_TIMEOUT_MS = 90_000;
const TEST_CONNECTION_TIMEOUT_MS = 30_000;

export interface OpenAiLlmConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly temperature?: number;
}

export interface ConnectionTestSuccess {
  readonly model: string;
  readonly latencyMs: number;
}

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function mapHttpError(status: number, bodyText: string, label: string): AppError {
  const detail = bodyText.trim().slice(0, 200);
  if (status === 401 || status === 403) {
    const restricted = /api-key\s+restrictions/i.test(bodyText);
    const suffix = restricted
      ? '：当前 API Key 无权调用该模型，请确认语音转写与大语言模型密钥未混用'
      : '';
    return createAppError('UNAUTHORIZED', `${label} 认证失败 (HTTP ${String(status)})${suffix}`, {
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

async function parseJsonLlmResponse(
  resp: Response,
  fallbackModel: string,
): Promise<ParsedLlmResponse> {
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
  return {
    content: extractMessageText(choice?.message?.content),
    reasoning:
      typeof choice?.message?.reasoning_content === 'string'
        ? choice.message.reasoning_content.trim()
        : '',
    model: typeof data.model === 'string' && data.model ? data.model : fallbackModel,
    finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : '',
  };
}

export class OpenAiCompatibleLlmAdapter implements LlmPort {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly config: OpenAiLlmConfig,
    fetchImpl?: typeof fetch,
    private readonly logger?: LoggerPort,
  ) {
    this.fetchImpl = fetchImpl ?? fetch;
  }

  async complete(request: LlmCompletionRequest): Promise<Result<LlmCompletionResponse, AppError>> {
    const baseUrl = normalizeBaseUrl(this.config.baseUrl);
    const model = request.model?.trim() || this.config.model.trim();
    if (!baseUrl || !this.config.apiKey.trim() || !model) {
      return err(createAppError('INVALID_INPUT', 'LLM 配置不完整', { retryable: false }));
    }
    if (request.signal?.aborted) {
      return err(createAppError('FORBIDDEN', 'LLM 请求已取消', { retryable: true }));
    }

    const endpoint = `${baseUrl}/chat/completions`;
    const timeoutMs = request.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
    const idleTimeoutMs = Math.min(request.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS, timeoutMs);
    const promptChars = request.systemPrompt.length + request.userPrompt.length;
    let includeTemperature = this.config.temperature !== undefined;
    let includeMaxTokens = Boolean(request.maxTokens);
    let useStream = request.stream === true;

    for (let attempt = 0; attempt < 3; attempt++) {
      const payload: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: request.systemPrompt },
          { role: 'user', content: request.userPrompt },
        ],
        ...(useStream ? { stream: true } : {}),
        ...(includeTemperature ? { temperature: this.config.temperature } : {}),
        ...(includeMaxTokens && request.maxTokens ? { max_tokens: request.maxTokens } : {}),
      };

      const startedAt = Date.now();
      const controller = new AbortController();
      let timeoutKind: 'idle' | 'total' | null = null;
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      const clearIdleTimer = (): void => {
        if (idleTimer !== null) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
      };
      const resetIdleTimer = (): void => {
        if (!useStream) return;
        clearIdleTimer();
        idleTimer = setTimeout(() => {
          timeoutKind = 'idle';
          controller.abort();
        }, idleTimeoutMs);
      };
      const totalTimer = setTimeout(() => {
        timeoutKind = 'total';
        controller.abort();
      }, timeoutMs);
      resetIdleTimer();

      const onExternalAbort = (): void => {
        controller.abort();
      };
      request.signal?.addEventListener('abort', onExternalAbort);
      this.logger?.info('LLM request started', {
        model,
        attempt: attempt + 1,
        promptChars,
        stream: useStream,
        timeoutMs,
        ...(useStream ? { idleTimeoutMs } : {}),
      });

      try {
        const resp = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: useStream ? 'text/event-stream, application/json' : 'application/json',
            Authorization: `Bearer ${this.config.apiKey.trim()}`,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        if (resp.ok) {
          resetIdleTimer();
          const contentType = (resp.headers.get('content-type') ?? '').toLowerCase();
          const isSse =
            useStream &&
            (contentType.includes('text/event-stream') ||
              (Boolean(resp.body) && !contentType.includes('application/json')));
          const parsed = isSse
            ? await readOpenAiSseResponse(resp, {
                fallbackModel: model,
                onActivity: resetIdleTimer,
                onStreamProgress: request.onStreamProgress,
              })
            : await parseJsonLlmResponse(resp, model);

          if (
            !parsed.content &&
            parsed.reasoning &&
            includeMaxTokens &&
            parsed.finishReason === 'length'
          ) {
            includeMaxTokens = false;
            continue;
          }
          if (!parsed.content) {
            return err(
              createAppError(
                'INTERNAL_ERROR',
                parsed.reasoning ? 'LLM 思考过程耗尽输出预算，正文字段为空' : 'LLM 返回空内容',
                { retryable: false },
              ),
            );
          }
          this.logger?.info('LLM request completed', {
            model: parsed.model,
            attempt: attempt + 1,
            stream: isSse,
            durationMs: Date.now() - startedAt,
            responseChars: parsed.content.length,
            reasoningChars: parsed.reasoning.length,
          });
          return ok({ content: parsed.content, model: parsed.model });
        }

        const bodyText = await resp.text().catch(() => '');
        this.logger?.warn('LLM request failed', {
          model,
          attempt: attempt + 1,
          status: resp.status,
          durationMs: Date.now() - startedAt,
        });
        if (resp.status === 400 && useStream && /stream/i.test(bodyText)) {
          useStream = false;
          continue;
        }
        if (resp.status === 400 && includeTemperature && /temperature/i.test(bodyText)) {
          includeTemperature = false;
          continue;
        }
        const mapped = mapHttpError(resp.status, bodyText, 'LLM');
        if (mapped.retryable && attempt < 2 && !request.signal?.aborted) {
          await sleep(400 * (attempt + 1));
          continue;
        }
        return err(mapped);
      } catch (error: unknown) {
        const durationMs = Date.now() - startedAt;
        if (request.signal?.aborted) {
          this.logger?.info('LLM request aborted', { model, attempt: attempt + 1, durationMs });
          return err(createAppError('FORBIDDEN', 'LLM 请求已取消', { retryable: true }));
        }
        if (timeoutKind === 'idle') {
          this.logger?.warn('LLM request idle timed out', {
            model,
            attempt: attempt + 1,
            idleTimeoutMs,
            durationMs,
          });
          return err(
            createAppError(
              'INTERNAL_ERROR',
              `LLM 长时间无响应（超过 ${String(Math.round(idleTimeoutMs / 1000))} 秒未收到新内容）`,
              { retryable: true, cause: error },
            ),
          );
        }
        if (timeoutKind === 'total') {
          this.logger?.warn('LLM request timed out', {
            model,
            attempt: attempt + 1,
            timeoutMs,
            durationMs,
          });
          return err(
            createAppError(
              'INTERNAL_ERROR',
              `LLM 响应总时长超时（超过 ${String(Math.round(timeoutMs / 1000))} 秒）`,
              { retryable: true, cause: error },
            ),
          );
        }
        this.logger?.warn('LLM network error', {
          model,
          attempt: attempt + 1,
          durationMs,
          message: error instanceof Error ? error.message : String(error),
        });
        if (attempt < 2 && !request.signal?.aborted) {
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
      } finally {
        clearTimeout(totalTimer);
        clearIdleTimer();
        request.signal?.removeEventListener('abort', onExternalAbort);
      }
    }

    return err(createAppError('INTERNAL_ERROR', 'LLM 请求重试耗尽', { retryable: true }));
  }

  async testConnection(): Promise<Result<ConnectionTestSuccess, AppError>> {
    const start = Date.now();
    const res = await this.complete({
      systemPrompt: 'Reply with OK.',
      userPrompt: 'ping',
      stream: false,
      timeoutMs: TEST_CONNECTION_TIMEOUT_MS,
    });
    if (!res.ok) {
      return res;
    }
    return ok({ model: res.value.model, latencyMs: Date.now() - start });
  }
}
