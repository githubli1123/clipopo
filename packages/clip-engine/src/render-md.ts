import type { ClipDocMeta } from '@clipopo/shared';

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
