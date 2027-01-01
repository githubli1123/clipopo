import { SiteSpecSchema } from '@clipopo/shared';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_SITE_SPECS,
  DEFAULT_GATE_TIMINGS,
  getDefaultSiteSpecs,
  isLoginLandingPath,
  matchSiteSpecForCapture,
  matchSiteSpecForClean,
  mergeSiteSpecs,
  parseSiteSpecOverridesJson,
  parseUrlPattern,
} from './index.js';

describe('@clipopo/site-specs', () => {
  it('validates all built-in site specs against SiteSpecSchema', () => {
    expect(BUILTIN_SITE_SPECS.length).toBeGreaterThanOrEqual(10);
    for (const spec of BUILTIN_SITE_SPECS) {
      const parsed = SiteSpecSchema.parse(spec);
      expect(parsed.id).toBe(spec.id);
    }

    const cloned = getDefaultSiteSpecs();
    expect(cloned).toEqual(BUILTIN_SITE_SPECS);
    expect(cloned[0]).not.toBe(BUILTIN_SITE_SPECS[0]);
    expect(DEFAULT_GATE_TIMINGS.humanGateTimeoutMs).toBe(180_000);
  });

  it('matches capture specs by hostPatterns and falls back to generic', () => {
    expect(matchSiteSpecForCapture('https://www.xiaohongshu.com/explore/123').id).toBe(
      'xiaohongshu',
    );
    expect(matchSiteSpecForCapture('https://xiaohongshu.com/discovery/item/abc').id).toBe(
      'xiaohongshu',
    );
    expect(matchSiteSpecForCapture('https://xhslink.com/o/xyz').id).toBe('xiaohongshu');
    expect(matchSiteSpecForCapture('https://mp.weixin.qq.com/s/abc').id).toBe('weixin');
    expect(matchSiteSpecForCapture('https://www.zhihu.com/question/123').id).toBe('zhihu');
    expect(matchSiteSpecForCapture('https://zhuanlan.zhihu.com/p/456').id).toBe('zhihu');
    const v2exCapture = matchSiteSpecForCapture('https://www.v2ex.com/t/1262135');
    expect(v2exCapture.id).toBe('v2ex');
    expect(v2exCapture.capture?.uaMode).toBe('native');

    // Clean-only sites fall back to generic capture config
    expect(matchSiteSpecForCapture('https://www.cnblogs.com/user/p/1.html').id).toBe('generic');
    expect(matchSiteSpecForCapture('https://example.com/post/1').id).toBe('generic');
  });

  it('captures RedNote with Xiaohongshu rules and limits note cleaning to detail URLs', () => {
    for (const url of [
      'https://www.rednote.com/discovery/item/6b2008b1?type=video',
      'https://rednote.com/explore/6b2008b1/',
    ]) {
      expect(matchSiteSpecForCapture(url).capture?.stateExtractorId).toBe('xiaohongshu');
      expect(matchSiteSpecForClean(url)?.clean?.adapterId).toBe('xiaohongshu');
    }
    for (const path of ['/', '/explore', '/explore/', '/discovery/item/', '/login']) {
      expect(matchSiteSpecForClean('https://www.rednote.com' + path)).toBeNull();
    }
    expect(matchSiteSpecForClean('https://notrednote.com/explore/abc')).toBeNull();
  });

  it('matches clean specs by urlPatterns/hostPatterns specificity', () => {
    expect(matchSiteSpecForClean('https://www.xiaohongshu.com/explore/123')?.id).toBe(
      'xiaohongshu',
    );
    expect(matchSiteSpecForClean('https://www.xiaohongshu.com/discovery/item/123')?.id).toBe(
      'xiaohongshu',
    );
    expect(matchSiteSpecForClean('https://www.xiaohongshu.com/login')).toBeNull();

    expect(matchSiteSpecForClean('https://zhuanlan.zhihu.com/p/123')?.id).toBe('zhihu');
    expect(matchSiteSpecForClean('https://www.zhihu.com/question/123')).toBeNull();
    expect(matchSiteSpecForClean('https://www.v2ex.com/t/1262135')).toBeNull();

    expect(matchSiteSpecForClean('https://mp.weixin.qq.com/s/abc')?.id).toBe('weixin');
    expect(matchSiteSpecForClean('https://www.cnblogs.com/foo/p/123.html')?.id).toBe('cnblogs');
    expect(matchSiteSpecForClean('https://blog.csdn.net/foo/article/details/1')?.id).toBe('csdn');
    expect(matchSiteSpecForClean('https://github.com/org/repo')?.id).toBe('github');
    expect(matchSiteSpecForClean('https://www.jianshu.com/p/abc')?.id).toBe('jianshu');
    expect(matchSiteSpecForClean('https://juejin.cn/post/123')?.id).toBe('juejin');
    expect(matchSiteSpecForClean('https://segmentfault.com/a/123')?.id).toBe('segmentfault');
    expect(matchSiteSpecForClean('https://unknown-blog.example.org/post/1')).toBeNull();
  });

  it('merges site spec overrides in append and replace modes without dropping defaults', () => {
    const base = getDefaultSiteSpecs();
    const mergedAppend = mergeSiteSpecs(base, [
      {
        id: 'xiaohongshu',
        gates: {
          hardLoginTexts: ['登录后查看', '手机号登录'],
        },
        clean: {
          removeSelectors: ['.new-popup', '.login-modal'],
          metaSelectors: {
            author: '.custom-author',
          },
        },
      },
      {
        id: 'zhihu',
        capture: {
          uaMode: 'native',
        },
      },
    ]);

    const zhihuAppend = mergedAppend.find((s) => s.id === 'zhihu');
    expect(zhihuAppend?.capture?.uaMode).toBe('native');

    const xhsAppend = mergedAppend.find((s) => s.id === 'xiaohongshu');
    expect(xhsAppend?.gates?.hardLoginTexts).toContain('小红书如何扫码');
    expect(xhsAppend?.gates?.hardLoginTexts).toContain('登录后查看');
    expect(xhsAppend?.gates?.hardLoginTexts?.filter((t) => t === '手机号登录')).toHaveLength(1);
    expect(xhsAppend?.clean?.removeSelectors).toContain('.author');
    expect(xhsAppend?.clean?.removeSelectors).toContain('.new-popup');
    expect(xhsAppend?.clean?.removeSelectors?.filter((s) => s === '.login-modal')).toHaveLength(1);
    expect(xhsAppend?.clean?.metaSelectors?.title).toBe('#detail-title');
    expect(xhsAppend?.clean?.metaSelectors?.author).toBe('.custom-author');

    const mergedReplace = mergeSiteSpecs(base, [
      {
        id: 'weixin',
        arrayMergeMode: 'replace',
        clean: {
          removeSelectors: ['.only-this-one'],
        },
      },
    ]);
    const wxReplace = mergedReplace.find((s) => s.id === 'weixin');
    expect(wxReplace?.clean?.removeSelectors).toEqual(['.only-this-one']);
    expect(wxReplace?.clean?.contentSelector).toBe('#js_content');
  });

  it('supports adding a new site spec and disabling an existing site via overrides', () => {
    const base = getDefaultSiteSpecs();
    const merged = mergeSiteSpecs(base, [
      {
        id: 'csdn',
        enabled: false,
      },
      {
        id: 'bilibili',
        label: '哔哩哔哩专栏',
        hostPatterns: ['www.bilibili.com'],
        urlPatterns: ['www.bilibili.com/read/*'],
        capture: {
          readySelectors: ['.article-holder'],
          scrollPreset: 'article_long',
        },
        clean: {
          contentSelector: '.article-holder',
          removeSelectors: ['.read-recommend-info'],
        },
      },
    ]);

    expect(matchSiteSpecForClean('https://blog.csdn.net/foo/article/details/1', merged)).toBeNull();
    expect(matchSiteSpecForClean('https://www.bilibili.com/read/cv123', merged)?.id).toBe(
      'bilibili',
    );
    expect(matchSiteSpecForCapture('https://www.bilibili.com/read/cv123', merged).id).toBe(
      'bilibili',
    );
  });

  it('validates JSON overrides, URL patterns, and optional CSS selector checks', () => {
    expect(parseUrlPattern('*')).toEqual({ host: '*', path: null });
    expect(parseUrlPattern('https://mp.weixin.qq.com/s/*')).toEqual({
      host: 'mp.weixin.qq.com',
      path: 's/*',
    });
    expect(parseUrlPattern('not a host')).toBeNull();

    expect(isLoginLandingPath('/login')).toBe(true);
    expect(isLoginLandingPath('/signin/oauth')).toBe(true);
    expect(isLoginLandingPath('/i/flow/login')).toBe(true);
    expect(isLoginLandingPath('/auth/login/callback')).toBe(true);
    expect(isLoginLandingPath('/account/login')).toBe(true);
    expect(isLoginLandingPath('/custom-auth/step1', ['/custom-auth'])).toBe(true);
    expect(isLoginLandingPath('/explore/123')).toBe(false);
    expect(
      DEFAULT_GATE_TIMINGS.hydrationDeadlineMs +
        DEFAULT_GATE_TIMINGS.scrollBudgetMs +
        DEFAULT_GATE_TIMINGS.postScrollMaxWaitMs,
    ).toBeLessThanOrEqual(DEFAULT_GATE_TIMINGS.totalCaptureDeadlineMs);

    const invalidJson = parseSiteSpecOverridesJson('{bad json');
    expect(invalidJson.overrides).toHaveLength(0);
    expect(invalidJson.errors[0]).toContain('JSON parse failed');

    const mixed = parseSiteSpecOverridesJson(
      JSON.stringify([
        { id: 'weixin', clean: { removeSelectors: ['.ok-sel'] } },
        { id: 'weixin', unknownProp: 1 },
        { id: 'weixin', urlPatterns: ['bad host'] },
        { id: 'weixin', clean: { contentSelector: 'invalid[[[' } },
      ]),
      {
        isSelectorValid: (sel) => !sel.includes('[[['),
      },
    );

    expect(mixed.overrides).toHaveLength(1);
    expect(mixed.errors).toHaveLength(3);
  });
});
