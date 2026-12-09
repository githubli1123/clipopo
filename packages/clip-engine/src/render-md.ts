import type { Block, CleanUsedImage, ClipDocMeta } from './types.js';

function escapeAlt(s: string): string {
  return s.replace(/[[\]]/g, '\\$&');
}

function escapeParens(url: string): string {
  return url.replace(/[()]/g, (m) => (m === '(' ? '%28' : '%29'));
}

function renderTable(b: Extract<Block, { type: 'table' }>): string {
  const esc = (s: string): string => s.replace(/\|/g, '\\|').replace(/\n/g, ' ').trim();
  const cols = Math.max(b.header.length, ...b.rows.map((r) => r.length), 1);
  const pad = (cells: readonly string[]): string[] => {
    const out = cells.map(esc);
    while (out.length < cols) {
      out.push('');
    }
    return out;
  };
  const header = pad(b.header);
  const lines = [`| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`];
  for (const row of b.rows) {
    lines.push(`| ${pad(row).join(' | ')} |`);
  }
  return lines.join('\n');
}

function recordUsedImage(
  usedImages: CleanUsedImage[],
  seenUrls: Set<string>,
  url: string,
  alt?: string,
): void {
  if (!/^https?:/i.test(url) || seenUrls.has(url)) {
    return;
  }
  seenUrls.add(url);
  usedImages.push(alt ? { url, alt } : { url });
}

function renderBlock(
  b: Block,
  imageMap: ReadonlyMap<string, string> | undefined,
  usedImages: CleanUsedImage[],
  seenUrls: Set<string>,
): string {
  switch (b.type) {
    case 'heading':
      return `${'#'.repeat(Math.min(Math.max(b.level, 1), 6))} ${b.text}`;
    case 'paragraph':
      return b.text;
    case 'image': {
      recordUsedImage(usedImages, seenUrls, b.src, b.alt);
      const mapped = imageMap?.get(b.src);
      const target = mapped ?? escapeParens(b.src);
      return `![${escapeAlt(b.alt ?? '')}](${target})`;
    }
    case 'quote':
      return b.text
        .split('\n')
        .map((line) => (line.trim() ? `> ${line}` : '>'))
        .join('\n');
    case 'list':
      return b.items
        .map((it) => `${'  '.repeat(it.depth)}${b.ordered ? '1. ' : '- '}${it.text}`)
        .join('\n');
    case 'code':
      return `\`\`\`${b.lang ?? ''}\n${b.text}\n\`\`\``;
    case 'table':
      return renderTable(b);
    case 'hr':
      return '---';
  }
}

export function renderBlocks(
  blocks: readonly Block[],
  imageMap?: ReadonlyMap<string, string>,
): { readonly body: string; readonly usedImages: CleanUsedImage[] } {
  const usedImages: CleanUsedImage[] = [];
  const seenUrls = new Set<string>();
  const parts = blocks
    .map((b) => renderBlock(b, imageMap, usedImages, seenUrls))
    .filter((s) => Boolean(s.trim()) || s === '---');
  return { body: parts.join('\n\n').trim(), usedImages };
}

export function frontmatter(meta: ClipDocMeta & { source: string; clippedAt: string }): string {
  const esc = (s: string): string => s.replace(/"/g, "'").replace(/\n/g, ' ');
  const lines = ['---', `title: "${esc(meta.title)}"`, `source: "${esc(meta.source)}"`];
  if (meta.author) {
    lines.push(`author: "${esc(meta.author)}"`);
  }
  if (meta.published) {
    lines.push(`published: "${esc(meta.published)}"`);
  }
  lines.push(`clipped: "${esc(meta.clippedAt)}"`, '---', '');
  return lines.join('\n');
}

/**
 * Replace image URLs in Markdown image syntax `![alt](url)` using the provided replacement map.
 * Used in two-phase clipping to rewrite `https://...` image URLs to `blob://<sha256>` or relative paths.
 */
export function rewriteImageUrls(
  markdown: string,
  replacements: ReadonlyMap<string, string>,
): string {
  if (replacements.size === 0) {
    return markdown;
  }
  return markdown.replace(
    /!\[([^\]]*)\]\(([^)\s]+)\)/g,
    (match, alt: string, rawTarget: string) => {
      const decoded = rawTarget.replace(/%28/g, '(').replace(/%29/g, ')');
      const replacement = replacements.get(rawTarget) ?? replacements.get(decoded);
      if (!replacement) {
        return match;
      }
      return `![${alt}](${replacement})`;
    },
  );
}
