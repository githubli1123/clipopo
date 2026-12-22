import { createAppError, err, ok } from '@clipopo/shared';
import { describe, expect, it, vi } from 'vitest';
import type { LlmPort } from '../ports.js';
import {
  buildEmbeddedVideoDetailsBlock,
  buildOfflineVideoNoteMarkdown,
  chunkTranscriptSegments,
  parseScreenshotMarkers,
  replaceScreenshotMarkers,
  summarizeVideoTranscript,
} from './index.js';

describe('@clipopo/core video helpers', () => {
  it('formats offline video notes with media placeholder, metadata, and grouped timeline', () => {
    const md = buildOfflineVideoNoteMarkdown({
      title: 'Demo Talk',
      mediaId: 'm1',
      durationSec: 150,
      sourceUrl: 'https://www.youtube.com/watch?v=abc',
      transcriptSource: 'platform_subtitle',
      segments: [
        { startSec: 5, endSec: 8, text: 'Hello everyone.' },
        { startSec: 32, endSec: 36, text: 'First topic.' },
        { startSec: 65, endSec: 70, text: 'Second minute.' },
      ],
    });

    expect(md).toContain('![Demo Talk](media://m1)');
    expect(md).toContain('时长：02:30');
    expect(md).toContain('转写来源：平台字幕');
    expect(md).toContain('[原链接](https://www.youtube.com/watch?v=abc)');
    expect(md).toContain('[00:05](#t=5) Hello everyone. First topic.');
    expect(md).toContain('[01:05](#t=65) Second minute.');

    const emptyMd = buildOfflineVideoNoteMarkdown({
      transcriptSource: 'none',
      segments: [],
    });
    expect(emptyMd).toContain('暂无可用字幕或转写内容。');
  });

  it('wraps embedded video notes inside a collapsible details block', () => {
    const html = buildEmbeddedVideoDetailsBlock({
      title: 'Intro <Part 1>',
      summaryMd: '- Key takeaway',
      segments: [{ startSec: 10, endSec: 15, text: 'Welcome.' }],
    });

    expect(html).toContain('<details>');
    expect(html).toContain('<summary>视频笔记与字幕：Intro &lt;Part 1&gt;</summary>');
    expect(html).toContain('- Key takeaway');
    expect(html).toContain('[00:10](#t=10) Welcome.');
    expect(html).toContain('</details>');
  });

  it('chunks transcript segments including oversized single lines', () => {
    expect(chunkTranscriptSegments([])).toEqual([]);
    expect(chunkTranscriptSegments([{ startSec: 0, endSec: 1, text: '   ' }])).toEqual([]);

    const chunks = chunkTranscriptSegments(
      [
        { startSec: 0, endSec: 10, text: 'A'.repeat(120) },
        { startSec: 10, endSec: 20, text: 'B'.repeat(120) },
      ],
      200,
    );
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toContain('[00:00]');
    expect(chunks[1]).toContain('[00:10]');

    const splitLong = chunkTranscriptSegments(
      [{ startSec: 0, endSec: 10, text: 'X'.repeat(450) }],
      200,
    );
    expect(splitLong.length).toBeGreaterThanOrEqual(3);
    expect(splitLong.every((c) => c.length <= 200)).toBe(true);
  });

  it('summarizes transcripts with single-chunk, multi-chunk merge, and error propagation', async () => {
    const emptyLlm: LlmPort = {
      complete: vi.fn(),
    };
    const emptyRes = await summarizeVideoTranscript(emptyLlm, {
      title: 'Empty',
      segments: [],
      style: 'concise',
      includeScreenshots: false,
    });
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) {
      expect(emptyRes.error.code).toBe('INVALID_INPUT');
    }

    const singleComplete = vi.fn<LlmPort['complete']>().mockResolvedValueOnce(
      ok({
        content: '## Summary\n\n- Point [00:10](#t=10)',
        model: 'gpt-test',
      }),
    );
    const singleRes = await summarizeVideoTranscript(
      { complete: singleComplete },
      {
        title: 'Single',
        segments: [{ startSec: 10, endSec: 15, text: 'Hello' }],
        style: 'concise',
        includeScreenshots: true,
        model: 'gpt-test',
      },
    );
    expect(singleRes).toEqual(
      ok({
        markdown: '## Summary\n\n- Point [00:10](#t=10)',
        model: 'gpt-test',
        chunkCount: 1,
      }),
    );
    expect(singleComplete.mock.calls[0]?.[0].systemPrompt).toContain('[Screenshot-MM:SS]');

    const multiComplete = vi
      .fn<LlmPort['complete']>()
      .mockResolvedValueOnce(ok({ content: 'Part 1 note', model: 'm1' }))
      .mockResolvedValueOnce(ok({ content: 'Part 2 note', model: 'm1' }))
      .mockResolvedValueOnce(ok({ content: 'Merged note', model: 'm1' }));
    const multiRes = await summarizeVideoTranscript(
      { complete: multiComplete },
      {
        title: 'Long',
        segments: [
          { startSec: 0, endSec: 10, text: 'A'.repeat(150) },
          { startSec: 60, endSec: 70, text: 'B'.repeat(150) },
        ],
        style: 'timeline',
        includeScreenshots: false,
        maxCharsPerChunk: 200,
      },
    );
    expect(multiRes).toEqual(
      ok({
        markdown: 'Merged note',
        model: 'm1',
        chunkCount: 2,
      }),
    );
    expect(multiComplete).toHaveBeenCalledTimes(3);
    expect(multiComplete.mock.calls[0]?.[0].systemPrompt).toContain(
      'Do not emit any `[Screenshot-...]` markers.',
    );

    const failLlm: LlmPort = {
      complete: vi
        .fn<LlmPort['complete']>()
        .mockResolvedValueOnce(ok({ content: 'ok', model: 'm1' }))
        .mockResolvedValueOnce(err(createAppError('RATE_LIMITED', '429', { retryable: true }))),
    };
    const failRes = await summarizeVideoTranscript(failLlm, {
      title: 'Fail',
      segments: [
        { startSec: 0, endSec: 10, text: 'A'.repeat(150) },
        { startSec: 60, endSec: 70, text: 'B'.repeat(150) },
      ],
      style: 'detailed',
      includeScreenshots: false,
      maxCharsPerChunk: 200,
    });
    expect(failRes.ok).toBe(false);
    if (!failRes.ok) {
      expect(failRes.error.code).toBe('RATE_LIMITED');
    }
  });

  it('parses and replaces screenshot markers cleanly', () => {
    const md = [
      'Intro',
      '[Screenshot-01:23]',
      'Duplicate [Screenshot-1:23]',
      'Invalid [Screenshot-01:75]',
      '[Screenshot-1:02:05]',
      '[Screenshot-09:10]',
    ].join('\n\n');

    const markers = parseScreenshotMarkers(md);
    expect(markers).toEqual([
      { raw: '[Screenshot-01:23]', seconds: 83, label: '01:23' },
      { raw: '[Screenshot-1:02:05]', seconds: 3725, label: '01:02:05' },
      { raw: '[Screenshot-09:10]', seconds: 550, label: '09:10' },
    ]);

    const hashA = 'a'.repeat(64);
    const hashB = 'b'.repeat(64);
    const replaced = replaceScreenshotMarkers(
      md,
      new Map([
        [83, hashA],
        [3725, hashB],
      ]),
    );
    expect(replaced).toContain(`![关键帧 01:23](blob://${hashA})`);
    expect(replaced).toContain(`![关键帧 01:02:05](blob://${hashB})`);
    expect(replaced).not.toContain('[Screenshot-09:10]');
    expect(replaced).toContain('[Screenshot-01:75]');
    expect(replaced).not.toContain('\n\n\n');
  });
});
