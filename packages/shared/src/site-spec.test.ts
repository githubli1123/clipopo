import { describe, expect, it } from 'vitest';
import {
  CaptureUaModeSchema,
  ScrollPresetSchema,
  SiteSpecOverrideSchema,
  SiteSpecSchema,
  SiteSpecsResponseSchema,
} from './index.js';

describe('@clipopo/shared site-spec contracts', () => {
  it('validates complete SiteSpec with defaults', () => {
    const parsed = SiteSpecSchema.parse({
      id: 'weixin',
      label: '微信公众号',
      hostPatterns: ['mp.weixin.qq.com'],
      urlPatterns: ['mp.weixin.qq.com/*'],
      capture: {
        readySelectors: ['#js_content'],
        scrollPreset: 'article_long',
        uaMode: 'chrome',
      },
      gates: {
        challengeTitlePatterns: ['环境异常'],
      },
      clean: {
        contentSelector: '#js_content',
        removeSelectors: ['.rich_media_tool'],
        adapterId: 'weixin',
      },
    });

    expect(parsed.enabled).toBe(true);
    expect(parsed.capture?.scrollPreset).toBe('article_long');
    expect(parsed.capture?.uaMode).toBe('chrome');
    expect(parsed.clean?.adapterId).toBe('weixin');
    expect(ScrollPresetSchema.options).toEqual(['article_long', 'gallery_light', 'default']);
    expect(CaptureUaModeSchema.options).toEqual(['chrome', 'native']);
  });

  it('rejects invalid site ids and empty hostPatterns', () => {
    expect(() =>
      SiteSpecSchema.parse({
        id: 'UpperCase_Invalid',
        label: 'Test',
        hostPatterns: ['example.com'],
      }),
    ).toThrow();

    expect(() =>
      SiteSpecSchema.parse({
        id: 'valid-id',
        label: 'Test',
        hostPatterns: [],
      }),
    ).toThrow();
  });

  it('validates strict SiteSpecOverride and rejects unknown keys', () => {
    const override = SiteSpecOverrideSchema.parse({
      id: 'xiaohongshu',
      capture: {
        uaMode: 'native',
      },
      clean: {
        removeSelectors: ['.new-banner'],
      },
      arrayMergeMode: 'append',
    });
    expect(override.id).toBe('xiaohongshu');
    expect(override.capture?.uaMode).toBe('native');
    expect(override.arrayMergeMode).toBe('append');

    expect(() =>
      SiteSpecOverrideSchema.parse({
        id: 'xiaohongshu',
        capture: {
          uaMode: 'safari',
        },
      }),
    ).toThrow();

    expect(() =>
      SiteSpecOverrideSchema.parse({
        id: 'xiaohongshu',
        unknownField: true,
      }),
    ).toThrow();

    expect(() =>
      SiteSpecOverrideSchema.parse({
        id: 'xiaohongshu',
        clean: {
          bogusKey: 'bad',
        },
      }),
    ).toThrow();
  });

  it('validates SiteSpecsResponse payload', () => {
    const res = SiteSpecsResponseSchema.parse({
      version: 'abc123def456',
      count: 1,
      specs: [
        {
          id: 'generic',
          label: '网页',
          hostPatterns: ['*'],
          capture: {
            readySelectors: ['article', 'main'],
            minReadyTextLength: 40,
            scrollPreset: 'default',
          },
        },
      ],
    });
    expect(res.count).toBe(1);
    expect(res.specs[0]?.enabled).toBe(true);
  });
});
