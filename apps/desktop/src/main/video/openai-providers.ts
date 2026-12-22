import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  computeAsrTimeoutMs,
  type AsrPort,
  type AsrTranscriptionRequest,
  type AsrTranscriptionResponse,
} from '@clipopo/core';
import {
  createAppError,
  err,
  ok,
  type AppError,
  type Result,
  type VideoTranscriptSegment,
} from '@clipopo/shared';
import type { AsrProtocol } from '../../shared/video-ipc-schemas.js';
import { mapHttpError, normalizeBaseUrl, type ConnectionTestSuccess } from './openai-llm.js';

export {
  OpenAiCompatibleLlmAdapter,
  type ConnectionTestSuccess,
  type OpenAiLlmConfig,
} from './openai-llm.js';

export interface OpenAiAsrConfig {
  readonly protocol?: AsrProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly language?: string;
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
    if (request.signal?.aborted) {
      return err(createAppError('FORBIDDEN', 'ASR 转写已取消', { retryable: true }));
    }

    const timeoutMs = request.timeoutMs ?? computeAsrTimeoutMs(request.durationSec);
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onExternalAbort = (): void => {
      controller.abort();
    };
    request.signal?.addEventListener('abort', onExternalAbort);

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
          signal: controller.signal,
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
      if (request.signal?.aborted) {
        return err(createAppError('FORBIDDEN', 'ASR 转写已取消', { retryable: true }));
      }
      if (timedOut) {
        return err(
          createAppError(
            'INTERNAL_ERROR',
            `ASR 转写超时（超过 ${String(Math.round(timeoutMs / 1000))} 秒）`,
            { retryable: true, cause: error },
          ),
        );
      }
      return err(
        createAppError('INTERNAL_ERROR', error instanceof Error ? error.message : 'ASR 请求失败', {
          retryable: true,
          cause: error,
        }),
      );
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onExternalAbort);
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
