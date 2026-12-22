import { describe, expect, it } from 'vitest';
import {
  parseAssSubtitles,
  parseJson3Subtitles,
  parseSrtSubtitles,
  parseSubtitleContent,
  parseVttSubtitles,
} from './subtitle-parser.js';

describe('subtitle-parser', () => {
  it('parses WebVTT cues, strips tags, skips headers, and deduplicates rolling captions', () => {
    const vtt = `WEBVTT

NOTE comment block

00:00:01.000 --> 00:00:03.500 align:start position:0%
<c>Hello</c> <b>world</b>

00:00:03.500 --> 00:00:05.000
Hello world

00:00:05.000 --> 00:00:08.250
Second &amp; final line
`;
    const segs = parseVttSubtitles(vtt);
    expect(segs).toEqual([
      { startSec: 1, endSec: 5, text: 'Hello world' },
      { startSec: 5, endSec: 8.25, text: 'Second & final line' },
    ]);
  });

  it('parses SRT subtitles cleanly', () => {
    const srt = `1
00:00:00,500 --> 00:00:02,000
First line

2
00:01:02,250 --> 00:01:05,000
Second line
continued
`;
    expect(parseSrtSubtitles(srt)).toEqual([
      { startSec: 0.5, endSec: 2, text: 'First line' },
      { startSec: 62.25, endSec: 65, text: 'Second line continued' },
    ]);
  });

  it('parses YouTube JSON3 subtitles and dispatches by extension', () => {
    const json3 = JSON.stringify({
      events: [
        { tStartMs: 1000, dDurationMs: 2500, segs: [{ utf8: 'Hi ' }, { utf8: 'there' }] },
        { tStartMs: 4000, dDurationMs: 500, segs: [{ utf8: '\n' }] },
        { tStartMs: 5000, dDurationMs: 3000, segs: [{ utf8: 'Next cue' }] },
      ],
    });
    expect(parseJson3Subtitles(json3)).toEqual([
      { startSec: 1, endSec: 3.5, text: 'Hi there' },
      { startSec: 5, endSec: 8, text: 'Next cue' },
    ]);
    expect(parseSubtitleContent(json3, '.en.json3')).toHaveLength(2);
    expect(parseSubtitleContent('not json', '.json3')).toEqual([]);
  });

  it('parses ASS/SSA dialogue lines and strips override tags', () => {
    const ass = `[Script Info]
Title: Test

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:02.50,0:00:05.00,Default,,0,0,0,,{\\an8}你好\\N世界
Dialogue: 0,0:01:10.00,0:01:13.20,Default,,0,0,0,,第二句, 带逗号
`;
    expect(parseAssSubtitles(ass)).toEqual([
      { startSec: 2.5, endSec: 5, text: '你好 世界' },
      { startSec: 70, endSec: 73.2, text: '第二句, 带逗号' },
    ]);
    expect(parseSubtitleContent(ass, '.zh.ass')).toHaveLength(2);
  });
});
