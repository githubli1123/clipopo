import type { CleanRule } from './types.js';

export const BUILTIN_RULES: readonly CleanRule[] = [
  {
    match: 'www.cnblogs.com/*/p/*',
    name: 'cnblogs',
    content: '#cnblogs_post_body',
    remove: [
      '#green_channel',
      '#blog-comments-placeholder',
      '#comment_form_container',
      '#author_profile',
      '.postDesc',
    ],
  },
  {
    match: 'blog.csdn.net/*',
    name: 'csdn',
    content: '#content_views',
    remove: [
      '.hide-article-box',
      '.hljs-button',
      '.recommend-list',
      '#toolBarBox',
      '.toolbar-wrapper',
    ],
  },
  {
    match: 'github.com',
    name: 'github',
    content: 'article.markdown-body',
    remove: ['.BorderGrid', '.Layout-sidebar'],
  },
  {
    match: 'www.jianshu.com/p/*',
    name: 'jianshu',
    content: 'article',
    remove: ['._2rhmJa ~ *', '.note-bottom-bar'],
  },
  {
    match: 'juejin.cn/post/*',
    name: 'juejin',
    content: 'article',
    remove: [
      '.sidebar',
      '.follow-button',
      '.comment-box',
      '.recommend-article-list',
      '.article-suspended-panel',
      '.column-view > aside',
    ],
  },
  {
    match: 'segmentfault.com/a/*',
    name: 'segmentfault',
    content: 'article',
    remove: ['.article-actions', '.side-bar-widget', '#comment-list', '.recommend-area'],
  },
  {
    match: 'mp.weixin.qq.com/*',
    name: 'weixin',
    content: '#js_content',
    remove: ['#js_pc_qr_code', '.qr_code_pc', '#js_profile_qrcode', '.rich_media_tool'],
  },
  {
    match: '*.xiaohongshu.com/explore/*',
    name: 'xiaohongshu',
    content: '#noteContainer',
    remove: [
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
    ],
    meta: {
      title: '#detail-title',
      author: '.author .username',
      published: '.bottom-container .date',
    },
  },
  {
    match: '*.xiaohongshu.com/discovery/item/*',
    name: 'xiaohongshu',
    content: '#noteContainer',
    remove: [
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
    ],
    meta: {
      title: '#detail-title',
      published: '.bottom-container .date',
    },
  },
  {
    match: 'zhuanlan.zhihu.com/*',
    name: 'zhihu',
    content: '.Post-RichTextContainer',
    remove: [
      '.Post-SideActions',
      '.Post-Side-Topics',
      '.FollowButton',
      '.ContentItem-actions',
      '.Post-Detail-Recommendations',
    ],
  },
];

export function getDefaultRules(): CleanRule[] {
  return BUILTIN_RULES.map((rule) => ({ ...rule }));
}
