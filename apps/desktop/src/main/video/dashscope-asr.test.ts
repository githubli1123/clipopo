import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAsrAdapter, resolveAsrProtocol } from './asr-factory.js';
import { DashScopeAsrAdapter } from './dashscope-asr.js';
import { OpenAiCompatibleAsrAdapter } from './openai-providers.js';

describe('DashScopeAsrAdapter & asr-factory', () => {
  let rootDir = '';

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'clipopo-dashscope-'));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it('infers protocol cleanly and builds the matching adapter', () => {
    expect(
      resolveAsrProtocol({
        baseUrl: 'https://ws-abc.cn-beijing.maas.aliyuncs.com/api/v1',
        model: 'paraformer-v2',
      }),
    ).toBe('dashscope');
    expect(
      resolveAsrProtocol({
        baseUrl: 'https://api.siliconflow.cn/v1',
        model: 'FunAudioLLM/SenseVoiceSmall',
      }),
    ).toBe('openai_compatible');
    expect(
      resolveAsrProtocol({
        protocol: 'openai_compatible',
        baseUrl: 'https://example.com/api/v1',
        model: 'paraformer-v2',
      }),
    ).toBe('openai_compatible');

    expect(
      createAsrAdapter({
        baseUrl: 'https://ws-abc.cn-beijing.maas.aliyuncs.com/api/v1',
        apiKey: 'sk-test',
        model: 'paraformer-v2',
      }),
    ).toBeInstanceOf(DashScopeAsrAdapter);
    expect(
      createAsrAdapter({
        baseUrl: 'https://api.siliconflow.cn/v1',
        apiKey: 'sk-test',
        model: 'FunAudioLLM/SenseVoiceSmall',
      }),
    ).toBeInstanceOf(OpenAiCompatibleAsrAdapter);
  });

  it('tests DashScope connectivity via getPolicy and surfaces 401/404 clearly', async () => {
    const fetchOk = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            data: { upload_host: 'https://dashscope-file-mgr.oss-cn-beijing.aliyuncs.com' },
          }),
          { status: 200 },
        ),
      ),
    );
    const okRes = await new DashScopeAsrAdapter(
      { baseUrl: 'https://dashscope.aliyuncs.com/api/v1', apiKey: 'sk-ok', model: 'paraformer-v2' },
      fetchOk,
    ).testConnection();
    expect(okRes.ok).toBe(true);

    const fetch404 = vi.fn<typeof fetch>(() => Promise.resolve(new Response('', { status: 404 })));
    const err404 = await new DashScopeAsrAdapter(
      {
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: 'sk-ok',
        model: 'paraformer-v2',
      },
      fetch404,
    ).testConnection();
    expect(err404.ok).toBe(false);
    if (!err404.ok) {
      expect(err404.error.message).toContain('/api/v1');
    }

    const fetch401 = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response('denied', { status: 401 })),
    );
    const err401 = await new DashScopeAsrAdapter(
      {
        baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
        apiKey: 'sk-bad',
        model: 'paraformer-v2',
      },
      fetch401,
    ).testConnection();
    expect(err401.ok).toBe(false);
    if (!err401.ok) {
      expect(err401.error.code).toBe('UNAUTHORIZED');
    }

    const fetch403OnSubmit = vi.fn<typeof fetch>((url) => {
      const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      if (target.includes('/uploads?action=getPolicy')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: { upload_host: 'https://dashscope-file-mgr.oss-cn-beijing.aliyuncs.com' },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            code: 'AccessDenied',
            message: 'Access denied by API-Key restrictions.',
          }),
          { status: 403 },
        ),
      );
    });
    const err403 = await new DashScopeAsrAdapter(
      {
        baseUrl: 'https://ws-abc.cn-beijing.maas.aliyuncs.com/api/v1',
        apiKey: 'sk-llm-only',
        model: 'paraformer-v2',
      },
      fetch403OnSubmit,
    ).testConnection();
    expect(err403.ok).toBe(false);
    if (!err403.ok) {
      expect(err403.error.code).toBe('UNAUTHORIZED');
      expect(err403.error.message).toContain('密钥未混用');
    }
  });

  it('uploads audio with file last, submits async task, polls until SUCCEEDED, and parses millisecond sentences', async () => {
    const audioFile = join(rootDir, 'clip audio.mp3');
    await writeFile(audioFile, Buffer.from('mp3-bytes'));

    let ossFieldKeys: string[] = [];
    let submitHeaders = new Headers();
    let submitBody: Record<string, unknown> = {};
    let resultAuthHeader: string | null = null;
    let pollCount = 0;

    const fetchImpl = vi.fn<typeof fetch>((url, init) => {
      const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      if (target.includes('/uploads?action=getPolicy')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: {
                policy: 'pol',
                signature: 'sig',
                upload_dir: 'dashscope-instant/abc',
                upload_host: 'https://oss.example.com',
                oss_access_key_id: 'ak',
                x_oss_object_acl: 'private',
                x_oss_forbid_overwrite: 'true',
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (target === 'https://oss.example.com') {
        const form = init?.body as FormData;
        ossFieldKeys = [...form.keys()];
        return Promise.resolve(new Response('', { status: 200 }));
      }
      if (target.endsWith('/services/audio/asr/transcription')) {
        submitHeaders = new Headers(init?.headers);
        submitBody = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
          string,
          unknown
        >;
        return Promise.resolve(
          new Response(JSON.stringify({ output: { task_id: 'task-123' } }), { status: 200 }),
        );
      }
      if (target.endsWith('/tasks/task-123')) {
        pollCount += 1;
        if (pollCount === 1) {
          return Promise.resolve(
            new Response(JSON.stringify({ output: { task_status: 'PENDING' } }), { status: 200 }),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              output: {
                task_status: 'SUCCEEDED',
                results: [{ transcription_url: 'https://result.example.com/t.json' }],
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (target === 'https://result.example.com/t.json') {
        const headers = new Headers(init?.headers);
        resultAuthHeader = headers.get('authorization');
        return Promise.resolve(
          new Response(
            JSON.stringify({
              transcripts: [
                {
                  sentences: [
                    { begin_time: 1500, end_time: 4200, text: '第一句转写' },
                    { begin_time: 4200, end_time: 8000, text: '第二句转写' },
                  ],
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('unexpected', { status: 500 }));
    });

    const adapter = new DashScopeAsrAdapter(
      {
        baseUrl: 'https://ws-abc.cn-beijing.maas.aliyuncs.com/api/v1/',
        apiKey: 'sk-dash',
        model: 'paraformer-v2',
        language: 'zh,en',
      },
      fetchImpl,
      10,
    );
    const res = await adapter.transcribe({ audioFilePath: audioFile });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(ossFieldKeys[ossFieldKeys.length - 1]).toBe('file');
    expect(submitHeaders.get('x-dashscope-async')).toBe('enable');
    expect(submitHeaders.get('x-dashscope-ossresourceresolve')).toBe('enable');
    expect(submitBody['model']).toBe('paraformer-v2');
    expect(pollCount).toBe(2);
    expect(resultAuthHeader).toBeNull();
    expect(res.value.segments).toEqual([
      { startSec: 1.5, endSec: 4.2, text: '第一句转写' },
      { startSec: 4.2, endSec: 8, text: '第二句转写' },
    ]);
  });

  it('stops polling immediately when AbortSignal fires and respects dynamic timeoutMs', async () => {
    const audioFile = join(rootDir, 'cancel.mp3');
    await writeFile(audioFile, Buffer.from('mp3-bytes'));

    const controller = new AbortController();
    let polls = 0;
    const fetchImpl = vi.fn<typeof fetch>((url) => {
      const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      if (target.includes('/uploads?action=getPolicy')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: {
                policy: 'pol',
                signature: 'sig',
                upload_dir: 'dir',
                upload_host: 'https://oss.example.com',
                oss_access_key_id: 'ak',
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (target === 'https://oss.example.com') {
        return Promise.resolve(new Response('', { status: 200 }));
      }
      if (target.endsWith('/services/audio/asr/transcription')) {
        return Promise.resolve(
          new Response(JSON.stringify({ output: { task_id: 'task-cancel' } }), { status: 200 }),
        );
      }
      if (target.endsWith('/tasks/task-cancel')) {
        polls += 1;
        setTimeout(() => controller.abort(), 5);
        return Promise.resolve(
          new Response(JSON.stringify({ output: { task_status: 'PENDING' } }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response('unexpected', { status: 500 }));
    });

    const adapter = new DashScopeAsrAdapter(
      {
        baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
        apiKey: 'sk-dash',
        model: 'paraformer-v2',
      },
      fetchImpl,
      5_000,
    );
    const res = await adapter.transcribe({
      audioFilePath: audioFile,
      signal: controller.signal,
      timeoutMs: 60_000,
      durationSec: 120,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('FORBIDDEN');
    }
    expect(polls).toBe(1);
  });

  it('aborts in-flight OSS upload immediately when AbortSignal fires', async () => {
    const audioFile = join(rootDir, 'upload-abort.mp3');
    await writeFile(audioFile, Buffer.from('mp3-bytes'));

    const controller = new AbortController();
    let uploadSignalAborted = false;
    const fetchImpl = vi.fn<typeof fetch>((url, init) => {
      const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      if (target.includes('/uploads?action=getPolicy')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: {
                policy: 'pol',
                signature: 'sig',
                upload_dir: 'dir',
                upload_host: 'https://oss.example.com',
                oss_access_key_id: 'ak',
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (target === 'https://oss.example.com') {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            uploadSignalAborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
          setTimeout(() => controller.abort(), 10);
        });
      }
      return Promise.resolve(new Response('unexpected', { status: 500 }));
    });

    const adapter = new DashScopeAsrAdapter(
      {
        baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
        apiKey: 'sk-dash',
        model: 'paraformer-v2',
      },
      fetchImpl,
      10,
    );
    const res = await adapter.transcribe({
      audioFilePath: audioFile,
      signal: controller.signal,
    });
    expect(uploadSignalAborted).toBe(true);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('FORBIDDEN');
    }
  });
});
