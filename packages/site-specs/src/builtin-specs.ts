import type { SiteSpec } from '@clipopo/shared';

export const BUILTIN_SITE_SPECS: readonly SiteSpec[] = [
  {
    id: 'xiaohongshu',
    label: '小红书',
    enabled: true,
    hostPatterns: [
      'xiaohongshu.com',
      '*.xiaohongshu.com',
      'xhslink.com',
      '*.xhslink.com',
      '*.rednote.com',
    ],
    urlPatterns: [
      '*.xiaohongshu.com/explore/*',
      '*.xiaohongshu.com/discovery/item/*',
      '*.rednote.com/explore/*',
      '*.rednote.com/discovery/item/*',
    ],
    capture: {
      readySelectors: ['#noteContainer', '.note-container'],
      minReadyTextLength: 1,
      transientPathPrefixes: ['/login', '/discovery/item/'],
      transientGraceMs: 8000,
      scrollPreset: 'gallery_light',
      stateExtractorId: 'xiaohongshu',
    },
    gates: {
      softModalCloseSelectors: [
        '.login-modal .icon-btn-wrapper',
        '.login-modal .close-button',
        '[class*="login-modal"] [class*="close"]',
      ],
      softModalContainerSelectors: ['.login-modal', '.reds-mask', '[class*="login-modal"]'],
      hardLoginPathPrefixes: ['/login'],
      hardLoginSelectors: ['.login-container'],
      hardLoginTexts: ['小红书如何扫码', '手机号登录'],
    },
    clean: {
      contentSelector: '#noteContainer',
      removeSelectors: [
        '.author',
        '.author-container',
        '.comments-el',
        '.note-detail-follow-btn',
        '.follow-button',
        '.arrow-controller',
        '#pagination-teleport-container',
        '.slider-pagination-container',
        '.fraction',
        '#copy-img-guide',
        '.engage-bar',
        '.tips-el',
        '.bottom-container',
        '.swiper-slide-duplicate',
        '.login-modal',
        '.reds-mask',
        '[class*="login-modal"]',
      ],
      metaSelectors: {
        title: '#detail-title',
        author: '.author .username',
        published: '.bottom-container .date',
      },
      adapterId: 'xiaohongshu',
    },
  },
  {
    id: 'weixin',
    label: '微信公众号',
    enabled: true,
    hostPatterns: ['mp.weixin.qq.com'],
    urlPatterns: ['mp.weixin.qq.com/*'],
    capture: {
      readySelectors: ['#js_content'],
      minReadyTextLength: 1,
      scrollPreset: 'article_long',
    },
    gates: {
      challengeTitlePatterns: ['环境异常', '请输入验证码'],
      challengeHtmlPatterns: ['weui-msg__title.*环境异常', 'js_verify'],
    },
    clean: {
      contentSelector: '#js_content',
      removeSelectors: [
        '#js_pc_qr_code',
        '.qr_code_pc',
        '#js_profile_qrcode',
        '.rich_media_tool',
        '.js_underline_link_tooltip',
      ],
      metaSelectors: {
        title: '#activity-name',
        author: '#js_name, .rich_media_meta_nickname',
        published: '#publish_time',
      },
      adapterId: 'weixin',
    },
  },
  {
    id: 'zhihu',
    label: '知乎',
    enabled: true,
    hostPatterns: ['zhuanlan.zhihu.com', 'www.zhihu.com', 'zhihu.com'],
    urlPatterns: ['zhuanlan.zhihu.com/*'],
    capture: {
      readySelectors: ['.Post-RichTextContainer', '.RichContent-inner'],
      minReadyTextLength: 1,
      scrollPreset: 'article_long',
    },
    gates: {
      softModalCloseSelectors: ['.Modal-closeButton'],
      softModalContainerSelectors: ['.Modal-wrapper', '.signFlowModal'],
      hardLoginPathPrefixes: ['/signin'],
    },
    clean: {
      contentSelector: '.Post-RichTextContainer',
      removeSelectors: [
        '.Post-SideActions',
        '.Post-Side-Topics',
        '.FollowButton',
        '.ContentItem-actions',
        '.Post-Detail-Recommendations',
        '.RichText-LinkCardContainer .LinkCard-backdrop',
      ],
      metaSelectors: {
        title: '.Post-Title',
        author: '.AuthorInfo-name',
      },
      adapterId: 'zhihu',
    },
  },
  {
    id: 'cnblogs',
    label: '博客园',
    enabled: true,
    hostPatterns: ['www.cnblogs.com'],
    urlPatterns: ['www.cnblogs.com/*/p/*'],
    clean: {
      contentSelector: '#cnblogs_post_body',
      removeSelectors: [
        '#green_channel',
        '#blog-comments-placeholder',
        '#comment_form_container',
        '#author_profile',
        '.postDesc',
      ],
    },
  },
  {
    id: 'csdn',
    label: 'CSDN',
    enabled: true,
    hostPatterns: ['blog.csdn.net'],
    urlPatterns: ['blog.csdn.net/*'],
    clean: {
      contentSelector: '#content_views',
      removeSelectors: [
        '.hide-article-box',
        '.hljs-button',
        '.recommend-list',
        '#toolBarBox',
        '.toolbar-wrapper',
      ],
    },
  },
  {
    id: 'github',
    label: 'GitHub',
    enabled: true,
    hostPatterns: ['github.com'],
    clean: {
      contentSelector: 'article.markdown-body',
      removeSelectors: ['.BorderGrid', '.Layout-sidebar'],
    },
  },
  {
    id: 'jianshu',
    label: '简书',
    enabled: true,
    hostPatterns: ['www.jianshu.com'],
    urlPatterns: ['www.jianshu.com/p/*'],
    clean: {
      contentSelector: 'article',
      removeSelectors: ['._2rhmJa ~ *', '.note-bottom-bar'],
    },
  },
  {
    id: 'juejin',
    label: '掘金',
    enabled: true,
    hostPatterns: ['juejin.cn'],
    urlPatterns: ['juejin.cn/post/*'],
    clean: {
      contentSelector: 'article',
      removeSelectors: [
        '.sidebar',
        '.follow-button',
        '.comment-box',
        '.recommend-article-list',
        '.article-suspended-panel',
        '.column-view > aside',
      ],
    },
  },
  {
    id: 'segmentfault',
    label: 'SegmentFault',
    enabled: true,
    hostPatterns: ['segmentfault.com'],
    urlPatterns: ['segmentfault.com/a/*'],
    clean: {
      contentSelector: 'article',
      removeSelectors: ['.article-actions', '.side-bar-widget', '#comment-list', '.recommend-area'],
    },
  },
  {
    id: 'v2ex',
    label: 'V2EX',
    enabled: true,
    hostPatterns: ['v2ex.com', '*.v2ex.com'],
    capture: {
      readySelectors: ['.topic_content', '#Main .box'],
      minReadyTextLength: 1,
      scrollPreset: 'default',
      uaMode: 'native',
    },
  },
  {
    id: 'generic',
    label: '网页',
    enabled: true,
    hostPatterns: ['*'],
    capture: {
      readySelectors: ['article', 'main', '[role="main"]'],
      minReadyTextLength: 40,
      scrollPreset: 'default',
    },
  },
];

export function cloneSiteSpec(spec: SiteSpec): SiteSpec {
  return {
    ...spec,
    hostPatterns: [...spec.hostPatterns],
    ...(spec.urlPatterns ? { urlPatterns: [...spec.urlPatterns] } : {}),
    ...(spec.capture
      ? {
          capture: {
            ...spec.capture,
            readySelectors: [...spec.capture.readySelectors],
            ...(spec.capture.transientPathPrefixes
              ? { transientPathPrefixes: [...spec.capture.transientPathPrefixes] }
              : {}),
            ...(spec.capture.uaMode ? { uaMode: spec.capture.uaMode } : {}),
          },
        }
      : {}),
    ...(spec.gates
      ? {
          gates: {
            ...(spec.gates.softModalCloseSelectors
              ? { softModalCloseSelectors: [...spec.gates.softModalCloseSelectors] }
              : {}),
            ...(spec.gates.softModalContainerSelectors
              ? { softModalContainerSelectors: [...spec.gates.softModalContainerSelectors] }
              : {}),
            ...(spec.gates.hardLoginPathPrefixes
              ? { hardLoginPathPrefixes: [...spec.gates.hardLoginPathPrefixes] }
              : {}),
            ...(spec.gates.hardLoginSelectors
              ? { hardLoginSelectors: [...spec.gates.hardLoginSelectors] }
              : {}),
            ...(spec.gates.hardLoginTexts
              ? { hardLoginTexts: [...spec.gates.hardLoginTexts] }
              : {}),
            ...(spec.gates.challengeTitlePatterns
              ? { challengeTitlePatterns: [...spec.gates.challengeTitlePatterns] }
              : {}),
            ...(spec.gates.challengeHtmlPatterns
              ? { challengeHtmlPatterns: [...spec.gates.challengeHtmlPatterns] }
              : {}),
          },
        }
      : {}),
    ...(spec.clean
      ? {
          clean: {
            ...spec.clean,
            ...(spec.clean.removeSelectors
              ? { removeSelectors: [...spec.clean.removeSelectors] }
              : {}),
            ...(spec.clean.keepSelectors ? { keepSelectors: [...spec.clean.keepSelectors] } : {}),
            ...(spec.clean.metaSelectors ? { metaSelectors: { ...spec.clean.metaSelectors } } : {}),
          },
        }
      : {}),
  };
}

export function getDefaultSiteSpecs(): SiteSpec[] {
  return BUILTIN_SITE_SPECS.map(cloneSiteSpec);
}
