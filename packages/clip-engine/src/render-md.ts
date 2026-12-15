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

/**
 * Replace `media://<id>` placeholders in Markdown syntax `![alt](media://<id>)` using a map of media ID -> target URL/path.
 */
export function rewriteMediaRefs(markdown: string, mediaMap: ReadonlyMap<string, string>): string {
  if (mediaMap.size === 0) {
    return markdown;
  }
  return markdown.replace(
    /!\[([^\]]*)\]\(media:\/\/([^)\s]+)\)/g,
    (match, alt: string, mediaId: string) => {
      const replacement = mediaMap.get(mediaId) ?? mediaMap.get(`media://${mediaId}`);
      if (!replacement) {
        return match;
      }
      return `![${alt}](${replacement})`;
    },
  );
}
