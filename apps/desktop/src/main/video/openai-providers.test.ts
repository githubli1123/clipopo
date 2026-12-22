import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LlmStreamProgress, LoggerPort } from '@clipopo/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenAiCompatibleAsrAdapter, OpenAiCompatibleLlmAdapter } from './openai-providers.js';

function createTestLogger() {
  const info = vi.fn<LoggerPort['info']>();
  const warn = vi.fn<LoggerPort['warn']>();
  const logger: LoggerPort = {
    debug: vi.fn(),
    info,
    warn,
    error: vi.fn(),
    fatal: vi.fn(),
    child: () => logger,
  };
  return { logger, info, warn };
}

describe('openai-providers', () => {
  let rootDir = '';

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'clipopo-openai-'));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it('retries LLM completion without temperature when endpoint rejects temperature parameter', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = vi.fn<typeof fetch>((_input, init) => {
      const bodyStr = typeof init?.body === 'string' ? init.body : '{}';
      bodies.push(JSON.parse(bodyStr) as Record<string, unknown>);
      if (bodies.length === 1) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { message: 'Unsupported parameter: temperature' } }),
            {
              status: 400,
            },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            model: 'o3-mini',
            choices: [{ message: { content: 'Summary OK' } }],
          }),
        ),
      );
    });

    const adapter = new OpenAiCompatibleLlmAdapter(
      {
        baseUrl: 'https://api.example.com/v1/',
        apiKey: 'sk-test',
        model: 'o3-mini',
        temperature: 0.7,
      },
      fetchImpl,
    );
    const res = await adapter.complete({ systemPrompt: 'sys', userPrompt: 'usr' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.content).toBe('Summary OK');
    expect(bodies[0]?.['temperature']).toBe(0.7);
    expect('temperature' in (bodies[1] ?? {})).toBe(false);
  });

  it('maps HTTP 401 to UNAUTHORIZED without retrying', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response('unauthorized', { status: 401 })),
    );
    const adapter = new OpenAiCompatibleLlmAdapter(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'bad', model: 'gpt-4o-mini' },
      fetchImpl,
    );
    const res = await adapter.complete({ systemPrompt: 's', userPrompt: 'u' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('UNAUTHORIZED');
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('transcribes verbose_json segments and falls back to plain text', async () => {
    const audioFile = join(rootDir, 'audio.mp3');
    await writeFile(audioFile, Buffer.from('fake-mp3-bytes'));

    const fetchVerbose = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            language: 'zh',
            segments: [
              { start: 0, end: 2.5, text: '第一句' },
              { start: 2.5, end: 5, text: '第二句' },
            ],
          }),
        ),
      ),
    );
    const asr = new OpenAiCompatibleAsrAdapter(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-asr', model: 'whisper-1' },
      fetchVerbose,
    );
    const res1 = await asr.transcribe({ audioFilePath: audioFile });
    expect(res1.ok).toBe(true);
    if (!res1.ok) return;
    expect(res1.value.segments).toHaveLength(2);

    const fetchPlain = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(JSON.stringify({ text: 'plain transcript' }))),
    );
    const asrPlain = new OpenAiCompatibleAsrAdapter(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-asr', model: 'whisper-1' },
      fetchPlain,
    );
    const res2 = await asrPlain.transcribe({ audioFilePath: audioFile });
    expect(res2.ok).toBe(true);
    if (!res2.ok) return;
    expect(res2.value.segments).toEqual([{ startSec: 0, endSec: 0, text: 'plain transcript' }]);
  });

  it('retries ASR transcription with minimal file + model fields on HTTP 400 (e.g. SiliconFlow SenseVoiceSmall)', async () => {
    const audioFile = join(rootDir, 'audio-sf.mp3');
    await writeFile(audioFile, Buffer.from('fake-mp3-bytes'));

    const sentFields: string[][] = [];
    const fetchImpl = vi.fn<typeof fetch>((_input, init) => {
      const form = init?.body as FormData;
      sentFields.push([...form.keys()]);
      if (sentFields.length === 1) {
        return Promise.resolve(
          new Response(JSON.stringify({ message: 'Unsupported response_format' }), { status: 400 }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ text: 'siliconflow ok' })));
    });

    const asr = new OpenAiCompatibleAsrAdapter(
      {
        baseUrl: 'https://api.siliconflow.cn/v1',
        apiKey: 'sk-sf',
        model: 'FunAudioLLM/SenseVoiceSmall',
        language: 'zh',
      },
      fetchImpl,
    );
    const res = await asr.transcribe({ audioFilePath: audioFile });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.segments).toEqual([{ startSec: 0, endSec: 0, text: 'siliconflow ok' }]);
    expect(sentFields[0]).toContain('response_format');
    expect(sentFields[0]).toContain('language');
    expect(sentFields[1]).toEqual(['file', 'model']);
  });

  it('retries LLM completion without max_tokens when reasoning_content exhausts token budget', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = vi.fn<typeof fetch>((_input, init) => {
      const bodyStr = typeof init?.body === 'string' ? init.body : '{}';
      bodies.push(JSON.parse(bodyStr) as Record<string, unknown>);
      if (bodies.length === 1) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              model: 'kimi-k3.1-pro',
              choices: [
                {
                  finish_reason: 'length',
                  message: { content: '', reasoning_content: 'Thinking about ping...' },
                },
              ],
            }),
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            model: 'kimi-k3.1-pro',
            choices: [
              {
                finish_reason: 'stop',
                message: { content: 'OK', reasoning_content: 'Done.' },
              },
            ],
          }),
        ),
      );
    });

    const adapter = new OpenAiCompatibleLlmAdapter(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'kimi-k3.1-pro' },
      fetchImpl,
    );
    const res = await adapter.complete({
      systemPrompt: 'Reply with OK.',
      userPrompt: 'ping',
      maxTokens: 16,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.content).toBe('OK');
    expect(bodies[0]?.['max_tokens']).toBe(16);
    expect('max_tokens' in (bodies[1] ?? {})).toBe(false);
  });

  it('omits max_tokens in testConnection and extracts text from array content parts', async () => {
    let sentBody: Record<string, unknown> = {};
    const fetchImpl = vi.fn<typeof fetch>((_input, init) => {
      sentBody = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
        string,
        unknown
      >;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            model: 'kimi-k3.1-pro',
            choices: [
              {
                finish_reason: 'stop',
                message: { content: [{ type: 'text', text: 'OK' }] },
              },
            ],
          }),
        ),
      );
    });

    const adapter = new OpenAiCompatibleLlmAdapter(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'kimi-k3.1-pro' },
      fetchImpl,
    );
    const res = await adapter.testConnection();
    expect(res.ok).toBe(true);
    expect('max_tokens' in sentBody).toBe(false);
  });

  it('probes POST /audio/transcriptions in ASR testConnection and flags 404 incompatible endpoints clearly', async () => {
    const fetch404 = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(JSON.stringify({ code: 'NotFound' }), { status: 404 })),
    );
    const asr404 = new OpenAiCompatibleAsrAdapter(
      {
        baseUrl: 'https://example.maas.aliyuncs.com/api/v1',
        apiKey: 'sk-test',
        model: 'paraformer-v2',
      },
      fetch404,
    );
    const res404 = await asr404.testConnection();
    expect(res404.ok).toBe(false);
    if (!res404.ok) {
      expect(res404.error.message).toContain('/audio/transcriptions');
      expect(res404.error.message).toContain('404');
    }

    const fetch401 = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response('unauthorized', { status: 401 })),
    );
    const asr401 = new OpenAiCompatibleAsrAdapter(
      { baseUrl: 'https://api.siliconflow.cn/v1', apiKey: 'bad', model: 'whisper-1' },
      fetch401,
    );
    const res401 = await asr401.testConnection();
    expect(res401.ok).toBe(false);
    if (!res401.ok) {
      expect(res401.error.code).toBe('UNAUTHORIZED');
    }

    const fetch400 = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response('invalid audio', { status: 400 })),
    );
    const asr400 = new OpenAiCompatibleAsrAdapter(
      {
        baseUrl: 'https://api.siliconflow.cn/v1',
        apiKey: 'sk-ok',
        model: 'FunAudioLLM/SenseVoiceSmall',
      },
      fetch400,
    );
    const res400 = await asr400.testConnection();
    expect(res400.ok).toBe(true);
  });

  it('does not retry on LLM timeout and logs warn with timeout message', async () => {
    const { logger, warn } = createTestLogger();
    const fetchImpl = vi.fn<typeof fetch>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    });

    const adapter = new OpenAiCompatibleLlmAdapter(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'kimi-k3.1-pro' },
      fetchImpl,
      logger,
    );
    const res = await adapter.complete({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      timeoutMs: 30,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.message).toContain('LLM 响应总时长超时');
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'LLM request timed out',
      expect.objectContaining({ model: 'kimi-k3.1-pro', attempt: 1, timeoutMs: 30 }),
    );
  });

  it('aborts in-flight LLM request immediately on external AbortSignal without retrying', async () => {
    const { logger, info } = createTestLogger();
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
        setTimeout(() => controller.abort(), 15);
      });
    });

    const adapter = new OpenAiCompatibleLlmAdapter(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'kimi-k3.1-pro' },
      fetchImpl,
      logger,
    );
    const res = await adapter.complete({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      timeoutMs: 5_000,
      signal: controller.signal,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('FORBIDDEN');
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(
      'LLM request aborted',
      expect.objectContaining({ model: 'kimi-k3.1-pro', attempt: 1 }),
    );
  });

  it('logs start and completion info for successful LLM requests', async () => {
    const { logger, info } = createTestLogger();
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            model: 'kimi-k3.1-pro',
            choices: [
              {
                finish_reason: 'stop',
                message: { content: '完成', reasoning_content: '思考中' },
              },
            ],
          }),
        ),
      ),
    );
    const adapter = new OpenAiCompatibleLlmAdapter(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'kimi-k3.1-pro' },
      fetchImpl,
      logger,
    );
    const res = await adapter.complete({ systemPrompt: 'sys', userPrompt: 'usr' });
    expect(res.ok).toBe(true);
    expect(info).toHaveBeenCalledWith(
      'LLM request started',
      expect.objectContaining({ model: 'kimi-k3.1-pro', attempt: 1, promptChars: 6 }),
    );
    expect(info).toHaveBeenCalledWith(
      'LLM request completed',
      expect.objectContaining({
        model: 'kimi-k3.1-pro',
        attempt: 1,
        responseChars: 2,
        reasoningChars: 3,
      }),
    );
  });

  it('streams SSE reasoning + content deltas, resets idle timer, and emits progress', async () => {
    const encoder = new TextEncoder();
    const events: LlmStreamProgress[] = [];
    const fetchImpl = vi.fn<typeof fetch>(() => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"model":"kimi-k3.1-pro","choices":[{"delta":{"reasoning_content":"思考一下"}}]}\n\n',
            ),
          );
          setTimeout(() => {
            controller.enqueue(
              encoder.encode('data: {"choices":[{"delta":{"content":"第一段"}}]}\n\n'),
            );
            setTimeout(() => {
              controller.enqueue(
                encoder.encode(
                  'data: {"choices":[{"delta":{"content":"第二段"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
                ),
              );
              controller.close();
            }, 35);
          }, 35);
        },
      });
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      );
    });

    const adapter = new OpenAiCompatibleLlmAdapter(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'kimi-k3.1-pro' },
      fetchImpl,
    );
    const res = await adapter.complete({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      stream: true,
      idleTimeoutMs: 60,
      timeoutMs: 2_000,
      onStreamProgress: (p) => events.push(p),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.content).toBe('第一段第二段');
    expect(events.some((e) => e.phase === 'thinking')).toBe(true);
    expect(events.some((e) => e.phase === 'writing' && e.contentChars === 6)).toBe(true);
  });

  it('aborts stalled SSE stream on idle timeout without retrying', async () => {
    const { logger, warn } = createTestLogger();
    const fetchImpl = vi.fn<typeof fetch>((_input, init) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener('abort', () => {
            controller.error(new DOMException('aborted', 'AbortError'));
          });
        },
      });
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      );
    });

    const adapter = new OpenAiCompatibleLlmAdapter(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'kimi-k3.1-pro' },
      fetchImpl,
      logger,
    );
    const res = await adapter.complete({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      stream: true,
      idleTimeoutMs: 30,
      timeoutMs: 5_000,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.message).toContain('LLM 长时间无响应');
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'LLM request idle timed out',
      expect.objectContaining({ model: 'kimi-k3.1-pro', idleTimeoutMs: 30 }),
    );
  });

  it('falls back to non-streaming on HTTP 400 stream rejection and handles JSON response when stream=true', async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const fetchFallback = vi.fn<typeof fetch>((_input, init) => {
      sentBodies.push(
        JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>,
      );
      if (sentBodies.length === 1) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { message: 'stream is not supported' } }), {
            status: 400,
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ model: 'm1', choices: [{ message: { content: 'fallback ok' } }] }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    });

    const adapter1 = new OpenAiCompatibleLlmAdapter(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'm1' },
      fetchFallback,
    );
    const res1 = await adapter1.complete({ systemPrompt: 's', userPrompt: 'u', stream: true });
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.value.content).toBe('fallback ok');
    }
    expect(sentBodies[0]?.['stream']).toBe(true);
    expect('stream' in (sentBodies[1] ?? {})).toBe(false);

    const fetchJson = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ model: 'm1', choices: [{ message: { content: 'json ok' } }] }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      ),
    );
    const adapter2 = new OpenAiCompatibleLlmAdapter(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'm1' },
      fetchJson,
    );
    const res2 = await adapter2.complete({ systemPrompt: 's', userPrompt: 'u', stream: true });
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.value.content).toBe('json ok');
    }
  });

  it('respects AbortSignal and custom timeoutMs in OpenAiCompatibleAsrAdapter', async () => {
    const audioFile = join(rootDir, 'audio-abort.mp3');
    await writeFile(audioFile, Buffer.from('fake-mp3-bytes'));

    const controller = new AbortController();
    const fetchAbort = vi.fn<typeof fetch>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
        setTimeout(() => controller.abort(), 15);
      });
    });
    const asr = new OpenAiCompatibleAsrAdapter(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-asr', model: 'whisper-1' },
      fetchAbort,
    );
    const abortRes = await asr.transcribe({
      audioFilePath: audioFile,
      signal: controller.signal,
      timeoutMs: 5_000,
    });
    expect(abortRes.ok).toBe(false);
    if (!abortRes.ok) {
      expect(abortRes.error.code).toBe('FORBIDDEN');
    }

    const fetchTimeout = vi.fn<typeof fetch>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    });
    const asrTimeout = new OpenAiCompatibleAsrAdapter(
      { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-asr', model: 'whisper-1' },
      fetchTimeout,
    );
    const timeoutRes = await asrTimeout.transcribe({
      audioFilePath: audioFile,
      timeoutMs: 25,
    });
    expect(timeoutRes.ok).toBe(false);
    if (!timeoutRes.ok) {
      expect(timeoutRes.error.message).toContain('ASR 转写超时');
    }
  });
});
