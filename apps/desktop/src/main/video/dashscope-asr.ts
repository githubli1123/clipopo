import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  computeAsrTimeoutMs,
  type AbortSignalLike,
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
import { mapHttpError, normalizeBaseUrl } from './openai-llm.js';
import type { ConnectionTestSuccess, OpenAiAsrConfig } from './openai-providers.js';

interface UploadPolicyData {
  readonly policy?: unknown;
  readonly signature?: unknown;
  readonly upload_dir?: unknown;
  readonly upload_host?: unknown;
  readonly oss_access_key_id?: unknown;
  readonly x_oss_object_acl?: unknown;
  readonly x_oss_forbid_overwrite?: unknown;
}

interface DashScopeSentence {
  readonly begin_time?: unknown;
  readonly end_time?: unknown;
  readonly text?: unknown;
}

interface DashScopeTranscript {
  readonly text?: unknown;
  readonly sentences?: readonly DashScopeSentence[];
}

function sleep(ms: number, signal?: AbortSignalLike): Promise<void> {
  if (signal?.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort);
  });
}

function strField(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

function parseLanguageHints(raw?: string): string[] {
  if (!raw?.trim()) {
    return ['zh', 'en'];
  }
  const list = raw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? list : ['zh', 'en'];
}

function parseTranscriptionJson(raw: unknown): VideoTranscriptSegment[] {
  if (!raw || typeof raw !== 'object') return [];
  const transcriptsRaw = (raw as { readonly transcripts?: unknown }).transcripts;
  if (!Array.isArray(transcriptsRaw)) return [];

  const segments: VideoTranscriptSegment[] = [];
  for (const item of transcriptsRaw as readonly DashScopeTranscript[]) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.sentences) && item.sentences.length > 0) {
      for (const rawSentence of item.sentences as readonly unknown[]) {
        if (!rawSentence || typeof rawSentence !== 'object') continue;
        const s = rawSentence as DashScopeSentence;
        const text = strField(s.text);
        if (!text) continue;
        const startMs =
          typeof s.begin_time === 'number' && Number.isFinite(s.begin_time) ? s.begin_time : 0;
        const endMs =
          typeof s.end_time === 'number' && Number.isFinite(s.end_time) ? s.end_time : startMs;
        const startSec = Math.max(0, startMs / 1000);
        const endSec = Math.max(startSec, endMs / 1000);
        segments.push({ startSec, endSec, text });
      }
      continue;
    }
    const text = strField(item.text);
    if (text) {
      segments.push({ startSec: 0, endSec: 0, text });
    }
  }
  return segments;
}

export class DashScopeAsrAdapter implements AsrPort {
  readonly maxSingleFileBytes = 500 * 1024 * 1024;
  private readonly fetchImpl: typeof fetch;
  private readonly pollIntervalMs: number;

  constructor(
    private readonly config: OpenAiAsrConfig,
    fetchImpl?: typeof fetch,
    pollIntervalMs = 2000,
  ) {
    this.fetchImpl = fetchImpl ?? fetch;
    this.pollIntervalMs = Math.max(10, pollIntervalMs);
  }

  private async fetchUploadPolicy(
    baseUrl: string,
    model: string,
  ): Promise<Result<UploadPolicyData, AppError>> {
    const resp = await this.fetchImpl(
      `${baseUrl}/uploads?action=getPolicy&model=${encodeURIComponent(model)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.config.apiKey.trim()}` },
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (resp.status === 404 || resp.status === 405) {
      return err(
        createAppError(
          'INVALID_INPUT',
          `请确认 Base URL 为 DashScope 原生地址（.../api/v1），当前返回 HTTP ${String(resp.status)}`,
          { retryable: false },
        ),
      );
    }
    if (!resp.ok) {
      const bodyText = await resp.text().catch(() => '');
      return err(mapHttpError(resp.status, bodyText, 'DashScope'));
    }
    const payload = (await resp.json()) as { readonly data?: UploadPolicyData };
    if (!payload.data || !strField(payload.data.upload_host)) {
      return err(
        createAppError('INTERNAL_ERROR', 'DashScope 上传凭证响应缺少 upload_host', {
          retryable: false,
        }),
      );
    }
    return ok(payload.data);
  }

  async testConnection(): Promise<Result<ConnectionTestSuccess, AppError>> {
    const baseUrl = normalizeBaseUrl(this.config.baseUrl);
    const model = this.config.model.trim();
    if (!baseUrl || !this.config.apiKey.trim() || !model) {
      return err(createAppError('INVALID_INPUT', 'DashScope ASR 配置不完整', { retryable: false }));
    }
    const start = Date.now();
    try {
      const policyRes = await this.fetchUploadPolicy(baseUrl, model);
      if (!policyRes.ok) {
        return policyRes;
      }
      return ok({ model, latencyMs: Date.now() - start });
    } catch (error: unknown) {
      return err(
        createAppError(
          'INTERNAL_ERROR',
          error instanceof Error ? error.message : 'DashScope 连通性检测失败',
          { retryable: true, cause: error },
        ),
      );
    }
  }

  async transcribe(
    request: AsrTranscriptionRequest,
  ): Promise<Result<AsrTranscriptionResponse, AppError>> {
    const baseUrl = normalizeBaseUrl(this.config.baseUrl);
    const model = request.model?.trim() || this.config.model.trim();
    if (!baseUrl || !this.config.apiKey.trim() || !model) {
      return err(createAppError('INVALID_INPUT', 'DashScope ASR 配置不完整', { retryable: false }));
    }

    if (request.signal?.aborted) {
      return err(createAppError('FORBIDDEN', 'DashScope 转写已取消', { retryable: true }));
    }

    const pollTimeoutMs = request.timeoutMs ?? computeAsrTimeoutMs(request.durationSec);
    const uploadTimeoutMs = Math.max(10 * 60_000, pollTimeoutMs);

    try {
      const policyRes = await this.fetchUploadPolicy(baseUrl, model);
      if (!policyRes.ok) return policyRes;
      if (request.signal?.aborted) {
        return err(createAppError('FORBIDDEN', 'DashScope 转写已取消', { retryable: true }));
      }
      const p = policyRes.value;
      const uploadHost = strField(p.upload_host);
      const uploadDir = strField(p.upload_dir);
      const safeName =
        basename(request.audioFilePath).replace(/[^A-Za-z0-9._-]/g, '_') || 'audio.mp3';
      const key = `${uploadDir}/${safeName}`;

      const buf = await readFile(request.audioFilePath);
      const form = new FormData();
      form.append('OSSAccessKeyId', strField(p.oss_access_key_id));
      form.append('Signature', strField(p.signature));
      form.append('policy', strField(p.policy));
      form.append('x-oss-object-acl', strField(p.x_oss_object_acl) || 'private');
      form.append('x-oss-forbid-overwrite', strField(p.x_oss_forbid_overwrite) || 'true');
      form.append('key', key);
      form.append('success_action_status', '200');
      form.append(
        'file',
        new Blob([new Uint8Array(buf)], { type: request.mimeType ?? 'audio/mpeg' }),
        safeName,
      );

      const uploadResp = await this.fetchImpl(uploadHost, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(uploadTimeoutMs),
      });
      if (!uploadResp.ok) {
        const bodyText = await uploadResp.text().catch(() => '');
        return err(
          createAppError(
            'INTERNAL_ERROR',
            `DashScope 临时文件上传失败 (HTTP ${String(uploadResp.status)}): ${bodyText.slice(0, 180)}`,
            { retryable: uploadResp.status >= 500 },
          ),
        );
      }

      if (request.signal?.aborted) {
        return err(createAppError('FORBIDDEN', 'DashScope 转写已取消', { retryable: true }));
      }
      const ossUrl = `oss://${key}`;
      const languageHints = parseLanguageHints(request.language ?? this.config.language);
      const submitResp = await this.fetchImpl(`${baseUrl}/services/audio/asr/transcription`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.apiKey.trim()}`,
          'Content-Type': 'application/json',
          'X-DashScope-Async': 'enable',
          'X-DashScope-OssResourceResolve': 'enable',
        },
        body: JSON.stringify({
          model,
          input: { file_urls: [ossUrl] },
          parameters: { language_hints: languageHints },
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!submitResp.ok) {
        const bodyText = await submitResp.text().catch(() => '');
        return err(mapHttpError(submitResp.status, bodyText, 'DashScope'));
      }
      const submitData = (await submitResp.json()) as {
        readonly output?: { readonly task_id?: unknown };
      };
      const taskId = strField(submitData.output?.task_id);
      if (!taskId) {
        return err(
          createAppError('INTERNAL_ERROR', 'DashScope 未返回 task_id', { retryable: false }),
        );
      }

      const deadline = Date.now() + pollTimeoutMs;
      let transcriptionUrl = '';
      while (Date.now() < deadline) {
        if (request.signal?.aborted) {
          return err(createAppError('FORBIDDEN', 'DashScope 转写已取消', { retryable: true }));
        }
        const pollResp = await this.fetchImpl(`${baseUrl}/tasks/${encodeURIComponent(taskId)}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${this.config.apiKey.trim()}` },
          signal: AbortSignal.timeout(15_000),
        });
        if (!pollResp.ok) {
          const bodyText = await pollResp.text().catch(() => '');
          return err(mapHttpError(pollResp.status, bodyText, 'DashScope'));
        }
        const pollData = (await pollResp.json()) as {
          readonly output?: {
            readonly task_status?: unknown;
            readonly message?: unknown;
            readonly results?: readonly {
              readonly transcription_url?: unknown;
              readonly message?: unknown;
            }[];
          };
        };
        const status = strField(pollData.output?.task_status).toUpperCase();
        if (status === 'SUCCEEDED') {
          transcriptionUrl = strField(pollData.output?.results?.[0]?.transcription_url);
          break;
        }
        if (status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN') {
          const reason =
            strField(pollData.output?.results?.[0]?.message) ||
            strField(pollData.output?.message) ||
            status;
          return err(
            createAppError('INTERNAL_ERROR', `DashScope 转写任务失败: ${reason}`, {
              retryable: false,
            }),
          );
        }
        await sleep(this.pollIntervalMs, request.signal);
      }

      if (request.signal?.aborted) {
        return err(createAppError('FORBIDDEN', 'DashScope 转写已取消', { retryable: true }));
      }
      if (!transcriptionUrl) {
        return err(
          createAppError('INTERNAL_ERROR', 'DashScope 转写任务超时或未返回结果地址', {
            retryable: true,
          }),
        );
      }

      const resultResp = await this.fetchImpl(transcriptionUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(60_000),
      });
      if (!resultResp.ok) {
        const bodyText = await resultResp.text().catch(() => '');
        return err(mapHttpError(resultResp.status, bodyText, 'DashScope'));
      }
      const segments = parseTranscriptionJson(await resultResp.json());
      if (segments.length === 0) {
        return err(
          createAppError('INTERNAL_ERROR', 'DashScope 返回空转写结果', { retryable: false }),
        );
      }
      return ok({ segments, language: languageHints[0], model });
    } catch (error: unknown) {
      return err(
        createAppError(
          'INTERNAL_ERROR',
          error instanceof Error ? error.message : 'DashScope 转写请求失败',
          { retryable: true, cause: error },
        ),
      );
    }
  }
}
