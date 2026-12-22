import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenAiCompatibleAsrAdapter, OpenAiCompatibleLlmAdapter } from './openai-providers.js';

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
});
