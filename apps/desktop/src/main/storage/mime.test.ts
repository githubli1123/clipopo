import { describe, expect, it } from 'vitest';
import { extFromMime, guessMimeFromPath } from './mime.js';

describe('desktop storage mime map', () => {
  it('maps image, video, audio, and document extensions to canonical MIME types', () => {
    expect(guessMimeFromPath('/tmp/photo.PNG')).toBe('image/png');
    expect(guessMimeFromPath('a/b/c.jpeg')).toBe('image/jpeg');
    expect(guessMimeFromPath('clip.mp4')).toBe('video/mp4');
    expect(guessMimeFromPath('clip.webm')).toBe('video/webm');
    expect(guessMimeFromPath('voice.mp3')).toBe('audio/mpeg');
    expect(guessMimeFromPath('notes.pdf')).toBe('application/pdf');
    expect(guessMimeFromPath('archive.unknown')).toBe('application/octet-stream');
  });

  it('resolves file extensions from MIME types including parameters and aliases', () => {
    expect(extFromMime('image/png')).toBe('png');
    expect(extFromMime('image/jpg')).toBe('jpg');
    expect(extFromMime('image/jpeg; charset=utf-8')).toBe('jpg');
    expect(extFromMime('video/mp4; codecs="avc1.42E01E"')).toBe('mp4');
    expect(extFromMime('video/quicktime')).toBe('mov');
    expect(extFromMime('audio/mpeg')).toBe('mp3');
    expect(extFromMime('application/octet-stream')).toBe('bin');
    expect(extFromMime('')).toBe('bin');
  });
});
