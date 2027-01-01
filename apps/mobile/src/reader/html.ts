import {
  buildPlatformTimestampUrl,
  parseBlobUriHash,
  parseMediaRefId,
  type CloudDocument,
  type MediaAsset,
} from '@clipopo/shared';
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import json from 'highlight.js/lib/languages/json';
import bash from 'highlight.js/lib/languages/bash';
import sql from 'highlight.js/lib/languages/sql';
import { Marked } from 'marked';
import katex from 'marked-katex-extension';

for (const [name, grammar] of Object.entries({ javascript, typescript, python, json, bash, sql })) {
  hljs.registerLanguage(name, grammar);
}

function escape(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function webLink(input?: string | null): string | null {
  if (!input || !/^https?:\/\//i.test(input)) return null;
  try {
    const url = new URL(input);
    return url.username || url.password ? null : url.href;
  } catch {
    return null;
  }
}

type Addresses = ReadonlyMap<string, string>;

function source(hash: string | null | undefined, urls: Addresses): string | null {
  return hash ? webLink(urls.get(hash.toLowerCase())) : null;
}

function image(url: string | null, alt: string): string {
  if (!url) return '<span class="missing">' + escape(alt || '图片暂不可用') + '</span>';
  return '<img src="' + escape(url) + '" alt="' + escape(alt) + '">';
}

function media(
  item: MediaAsset,
  alt: string,
  urls: Addresses,
  seekable: boolean,
  expiresAt?: string,
) {
  const main = source(item.blobHash, urls);
  const live = item.kind === 'live_photo';
  const title = escape(item.title || item.caption || alt || (live ? '实况照片' : '媒体'));
  if (item.kind === 'image') return image(main, item.alt || alt);
  const poster = source(item.posterBlobHash, urls) ?? (live ? main : null);
  const file = live ? source(item.motionBlobHash, urls) : main;
  const original = webLink(item.sourceUrl);
  const link = original ? '<a href="' + escape(original) + '">打开来源 ↗</a>' : '';
  const cover = poster ? ' poster="' + escape(poster) + '"' : '';
  const player = item.kind === 'audio' ? 'audio' : 'video';
  const playback = live && poster ? 'data-live-photo preload="none"' : 'preload="metadata"';
  const expiry = expiresAt ? ' data-expires="' + Date.parse(expiresAt) + '"' : '';
  const target = seekable ? expiry + ' data-seekable' : '';
  const body = file
    ? `<${player} controls playsinline ${playback}${target}${cover} src="${escape(file)}"></${player}>`
    : (poster ? image(poster, alt) : '') +
      '<span class="missing">' +
      (live ? '实况视频' : '媒体文件') +
      '未上云</span>';
  return (
    '<span class="media">' + body + '<span class="caption">' + title + ' ' + link + '</span></span>'
  );
}

export function timelineTrack(doc: CloudDocument) {
  const tracks = doc.mediaManifest?.filter((m) => ['audio', 'video', 'embed'].includes(m.kind));
  const item = tracks?.length === 1 ? tracks[0] : undefined;
  return item?.role === 'decorative' ? undefined : item;
}

function timelineTarget(doc: CloudDocument, urls: Addresses) {
  const item = timelineTrack(doc);
  if (!item) return;
  if (item.blobHash) return source(item.blobHash, urls) ? { item, external: null } : undefined;
  if (doc.kind !== 'video_note' || item.kind === 'audio') return;
  const external = webLink(doc.sourceUrl) ?? webLink(item.sourceUrl);
  return external ? { item, external } : undefined;
}

export function readingHtml(doc: CloudDocument, urls: Addresses, expiresAt?: string): string {
  const items = new Map(doc.mediaManifest?.map((item) => [item.id, item]));
  const target = timelineTarget(doc, urls);
  let referenced = false;
  const markdown = new Marked(
    katex({
      output: 'mathml',
      throwOnError: false,
      trust: false,
      maxExpand: 500,
      maxSize: 20,
      nonStandard: true,
    }),
    {
      gfm: true,
      renderer: {
        html: ({ text }) => escape(text),
        image({ href, text }) {
          const id = parseMediaRefId(href);
          const item = id && items.get(id);
          if (item) return media(item, text, urls, target?.item === item, expiresAt);
          if (id) return '<span class="missing">媒体暂不可用 · ' + escape(text || id) + '</span>';
          return image(source(parseBlobUriHash(href), urls), text);
        },
        link({ href, tokens }) {
          const label = this.parser.parseInline(tokens);
          if (/^#t=\d{1,7}(?:\.\d+)?$/.test(href)) {
            if (!target || !referenced) return label;
            const seconds = href.slice(3);
            if (!target.external)
              return '<button data-time="' + seconds + '">' + label + '</button>';
            const url = webLink(buildPlatformTimestampUrl(target.external, Number(seconds)));
            return url ? '<a href="' + escape(url) + '">' + label + ' · 打开来源 ↗</a>' : label;
          }
          const url = webLink(href);
          return url ? '<a href="' + escape(url) + '">' + label + '</a>' : label;
        },
        code({ text, lang }) {
          const language = lang?.split(/\s/)[0];
          const inner =
            language && hljs.getLanguage(language) && text.length <= 50000
              ? hljs.highlight(text, { language }).value
              : escape(text);
          return '<pre><code>' + inner + '</code></pre>';
        },
      },
    },
  );
  // Resolve the actual Markdown media reference even when a timestamp precedes the player.
  if (target && doc.contentMd.includes('#t='))
    markdown.use({
      walkTokens(token) {
        if (token.type !== 'image' || typeof token.href !== 'string') return;
        const id = parseMediaRefId(token.href);
        if (id && items.get(id) === target.item) referenced = true;
      },
    });
  const body = markdown.parse(doc.contentMd, { async: false });
  const original = webLink(doc.sourceUrl);
  return `<!DOCTYPE html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: http:; media-src https: http:; base-uri 'none'; form-action 'none'">
<style>
:root{color-scheme:light dark;--ink:#20262d;--quiet:#526171;--line:#dce2e6;--sheet:#fff;--panel:#f3f6f8;--link:#075c92;--token:#9b364c}
@media(prefers-color-scheme:dark){:root{--ink:#edf1f4;--quiet:#b0baca;--line:#3d464e;--sheet:#171b20;--panel:#242b32;--link:#8bcaff;--token:#f3a6b9}}
body{margin:0 auto;max-width:720px;padding:18px 22px 80px;background:var(--sheet);color:var(--ink);font:17px/1.8 system-ui;overflow-wrap:anywhere}
h1,h2,h3{line-height:1.35}h1{font-size:1.65em}h2{font-size:1.35em}h3{font-size:1.12em}
small,.caption,.missing{font-size:14px;color:var(--quiet)}a,button,.hljs-string,.hljs-attr{color:var(--link)}
button{background:var(--panel);border:none;border-radius:6px;padding:7px 8px;font-size:15px}
pre,code{background:var(--panel);border-radius:6px;font-size:15px}pre{padding:16px;overflow:auto}
.hljs-keyword,.hljs-number,.hljs-literal{color:var(--token)}.hljs-comment{color:var(--quiet)}
table,math[display=block]{display:block;overflow:auto}table{border-collapse:collapse;font-size:15px}
td,th{border:1px solid var(--line);padding:7px 12px}th{background:var(--panel)}
blockquote{margin:18px 0;border-left:3px solid var(--line);padding-left:16px;color:var(--quiet)}
img,video,audio{display:block;max-width:100%;margin:12px auto;border-radius:8px}video,audio{width:100%}
.media,.missing,.caption{display:block}.media{background:var(--panel);border-radius:12px;margin:18px 0;padding:1px 12px 10px}
</style></head><body><h1>${escape(doc.title)}</h1><small>${escape(doc.author ?? '')}
${original ? '<a href="' + escape(original) + '">查看原文 ↗</a>' : ''}</small>${body}</body></html>`;
}

export const renewPlayer = 'renew-player';

export function playbackReply(reply: { url: string; expiresAt: string } | { error: string }) {
  const result =
    'error' in reply ? reply : { url: webLink(reply.url), expires: Date.parse(reply.expiresAt) };
  return 'window.clipopoPlayback?.(' + JSON.stringify(result) + ');true;';
}

// Only the native reader knows which hash to renew. Time jumps stay in the page.
export const playerControls = `
(function() {
let pending;
function position(player, time, resume) {
  player.currentTime = time;
  if (resume) player.play().catch(function(){ player.controls = true; });
}
function failureMessage(element, text) {
  if (element.dataset.failed) return;
  const failure = document.createElement('span');
  failure.className = 'missing';
  failure.textContent = text;
  element.after(failure);
  element.dataset.failed = 'true';
}
function renew(player, time, resume) {
  if (!player.dataset.expires || Date.now() < Number(player.dataset.expires)) return false;
  if (pending) {
    pending.time = time;
    pending.resume = resume;
    return true;
  }
  if (player.dataset.failed) {
    player.nextElementSibling.remove();
    delete player.dataset.failed;
  }
  pending = {player, time, resume};
  window.ReactNativeWebView.postMessage('${renewPlayer}');
  return true;
}
window.clipopoPlayback = function(result) {
  if (!pending) return;
  const {player, time, resume} = pending;
  pending = null;
  if (!result.url) return failureMessage(player, result.error || '播放地址不可用');
  if (result.expires <= Date.now()) return failureMessage(player, '播放地址已过期，请核对设备时间');
  player.dataset.expires = result.expires;
  player.src = result.url;
  position(player, time, resume);
};
function mediaError(element) {
  if (!element.matches('video,audio,img') || element.dataset.failed) return;
  if (element.hasAttribute('data-seekable')) {
    if (pending || renew(element, element.currentTime, !element.paused)) return;
    const error = element.error;
    if (error) return failureMessage(element, '播放失败，' + (error.message || '媒体错误 ' + error.code));
  }
  failureMessage(element, '附件加载失败，请刷新阅读页');
}
document.addEventListener('error', function(event) {
  if (event.target instanceof Element) mediaError(event.target);
}, true);
document.querySelectorAll('img,video,audio').forEach(function(element) {
  if (element.error || (element.complete && !element.naturalWidth)) mediaError(element);
});
// Calling load() with src still set reopens the decoder on Android, even with preload="none".
document.addEventListener('ended', function(event) {
  const player = event.target;
  if (!(player instanceof HTMLVideoElement) || !player.hasAttribute('data-live-photo') || !player.ended) return;
  const poster = player.cloneNode(false);
  poster.muted = player.muted;
  const focused = document.activeElement === player;
  player.replaceWith(poster);
  player.removeAttribute('src');
  player.load();
  if (focused) poster.focus({preventScroll: true});
}, true);
document.addEventListener('click', function(event) {
  const button = event.target.closest('button[data-time]');
  if (!button) return;
  const player = document.querySelector('[data-seekable]');
  if (!player) return;
  player.scrollIntoView({block:'center'});
  const time = Number(button.dataset.time);
  if (!renew(player, time, true)) position(player, time, true);
});
})();
true;`;
