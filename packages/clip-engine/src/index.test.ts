import { describe, expect, it } from 'vitest';
import { CLIP_ENGINE_VERSION } from './index.js';

describe('@clipopo/clip-engine', () => {
  it('exposes package version placeholder', () => {
    expect(CLIP_ENGINE_VERSION).toBe('0.0.0');
  });
});
