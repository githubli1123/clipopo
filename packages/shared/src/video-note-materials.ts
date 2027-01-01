import type { MediaAsset } from './clip.js';
import { formatVideoTimestamp, formatVideoTimestampLink } from './video-routing.js';

function noteBody(markdown: string) {
  let fence: string | undefined;
  return markdown
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (!fence && !marker) return true;
      if (!fence) fence = marker;
      else if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
      return false;
    })
    .join('\n');
}

// Only the generated sections of a single-media note can be shared with the model.
export function videoNoteMaterials(doc: {
  kind: string;
  contentMd: string;
  mediaManifest?: readonly MediaAsset[];
  assetHashes?: readonly string[];
}) {
  if (doc.kind !== 'video_note') return;
  const sources = doc.mediaManifest?.filter((m) => ['video', 'audio', 'embed'].includes(m.kind));
  if (sources?.length !== 1) return;
  const media = sources[0]!;
  const body = noteBody(doc.contentMd);
  if (media.role === 'decorative' || !body.includes('(media://' + media.id + ')')) return;
  const sections = body.split(/^## (?:语音转写|字幕)与时间轴[ \t]*\r?$/m);
  const text =
    sections.length < 2
      ? ''
      : sections
          .at(-1)!
          .split(/^#/m)[0]!
          .split('\n')
          .filter((line) => {
            const match = /^(\[[\d:]+\]\(#t=(\d+)\)) \S/.exec(line);
            if (!match) return false;
            const startSec = Number(match[2]);
            return (
              Number.isSafeInteger(startSec) &&
              startSec < (media.durationSec ?? Infinity) &&
              match[1] === formatVideoTimestampLink(startSec)
            );
          })
          .join('\n');
  const frames: { startSec: number; hash: string }[] = [];
  const owned = new Set(doc.assetHashes);
  const saved = body.split(/^## (画面预览|关键帧与时间点)[ \t]*\r?$/m);
  for (let i = saved.length - 1; i > 0 && !frames.length; i -= 2) {
    const section = saved[i]!.split(/^#/m)[0]!
      .trim()
      .split(/\r?\n\r?\n/);
    const preview = saved[i - 1] === '画面预览';
    for (let j = 0; j + 1 < section.length && frames.length < 8; j += 2) {
      const image = section[preview ? j : j + 1]!;
      const link = section[preview ? j + 1 : j]!;
      const startSec = Number(/\(#t=(\d+)\)$/.exec(link)?.[1]);
      const hash = /\]\(blob:\/\/([a-f0-9]{64})\)$/.exec(image)?.[1];
      if (
        !hash ||
        !owned.has(hash) ||
        !Number.isSafeInteger(startSec) ||
        startSec <= (frames.at(-1)?.startSec ?? -1) ||
        startSec >= (media.durationSec ?? Infinity) ||
        link !== formatVideoTimestampLink(startSec)
      )
        continue;
      const label = preview ? '画面预览 ' + formatVideoTimestamp(startSec) : '视频原帧';
      if (image === '![' + label + '](blob://' + hash + ')') frames.push({ hash, startSec });
    }
  }
  return { media, text, frames };
}
