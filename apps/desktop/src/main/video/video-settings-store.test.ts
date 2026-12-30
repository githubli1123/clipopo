import { VideoClipSettingsSchema } from '@clipopo/shared';
import { describe, expect, it } from 'vitest';
import { VideoSettingsStore } from './video-settings-store.js';

describe('VideoSettingsStore', () => {
  it('retains capture preferences, tool overrides and proxy settings across restarts', () => {
    const values = new Map<string, string>();
    const kv = {
      getKv: (key: string) => values.get(key) ?? null,
      setKv: (key: string, value: string) => values.set(key, value),
    };
    const settings = new VideoSettingsStore(kv);
    expect(settings.getSettings()).toMatchObject({
      preset: 'full_archive',
      safetyValves: { qualityCap: '720p' },
    });
    const saved = VideoClipSettingsSchema.parse({
      preset: 'lightweight',
      safetyValves: {
        qualityCap: '1080p',
        maxAutoArchiveBytes: 12345,
        maxAutoArchiveDurationSec: 600,
      },
    });
    settings.setSettings(saved);
    settings.setToolOverrides({ 'yt-dlp': ' /opt/bin/yt-dlp ', ffmpeg: ' ' });
    settings.setProxyUrl(' http://localhost:8080 ');
    const reopened = new VideoSettingsStore(kv);
    expect(reopened.getSettings()).toEqual(saved);
    expect(reopened.getToolOverrides()).toEqual({ 'yt-dlp': '/opt/bin/yt-dlp' });
    expect(reopened.getProxyUrl()).toBe('http://localhost:8080');
    expect([...values.keys()]).toEqual([
      'video_clip_settings',
      'video_tool_overrides',
      'video_proxy_url',
    ]);
  });
});
