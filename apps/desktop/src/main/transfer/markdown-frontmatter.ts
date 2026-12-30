import { DocumentKindSchema, FolderPathSchema, type DocumentKind } from '@clipopo/shared';
import type { LocalDocument } from '../db/types.js';

const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i;
const MAX_FOLDER_DEPTH = 3;

export interface ParsedFrontmatterFields {
  readonly title?: string;
  readonly kind?: DocumentKind;
  readonly folder?: string;
  readonly tags: readonly string[];
  readonly sourceUrl?: string;
  readonly author?: string;
  readonly publishedAt?: string;
}

export interface ParsedMarkdownDocument {
  readonly fields: ParsedFrontmatterFields;
  readonly bodyMd: string;
}

function escapeYaml(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[\r\n]+/g, ' ');
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parseTagList(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const inner =
    trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1).trim() : trimmed;
  if (!inner) return [];
  return inner
    .split(',')
    .map((part) => unquoteYamlScalar(part).replace(/^#+/, '').trim())
    .filter((tag) => tag.length > 0 && tag.length <= 64);
}

function dedupeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = raw.replace(/^#+/, '').trim();
    if (!clean || clean.length > 64 || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 50) break;
  }
  return out;
}

function parseHttpUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

export function buildPortableFrontmatter(doc: LocalDocument): string {
  const lines = ['---', `title: "${escapeYaml(doc.title)}"`, `kind: "${doc.kind}"`];
  if (doc.folderPath) {
    lines.push(`folder: "${escapeYaml(doc.folderPath)}"`);
  }
  if (doc.tags.length > 0) {
    lines.push(`tags: [${doc.tags.map((t) => `"${escapeYaml(t)}"`).join(', ')}]`);
  }
  if (doc.sourceUrl) {
    lines.push(`source: "${escapeYaml(doc.sourceUrl)}"`);
  }
  if (doc.author) {
    lines.push(`author: "${escapeYaml(doc.author)}"`);
  }
  if (doc.publishedAt) {
    lines.push(`published: "${escapeYaml(doc.publishedAt)}"`);
  }
  lines.push(`created: "${escapeYaml(doc.createdAt)}"`);
  lines.push(`updated: "${escapeYaml(doc.updatedAt)}"`, '---', '');
  return lines.join('\n');
}

export function parseMarkdownFrontmatter(rawMarkdown: string): ParsedMarkdownDocument {
  const normalized = rawMarkdown.replace(/^\uFEFF/, '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(normalized);
  if (!match) {
    return {
      fields: { tags: [] },
      bodyMd: normalized.trim(),
    };
  }

  const rawBlock = match[1] ?? '';
  const bodyMd = normalized
    .slice(match[0].length)
    .replace(/^\r?\n+/, '')
    .trimEnd();
  const scalarMap = new Map<string, string>();
  const collectedTags: string[] = [];
  let inTagsList = false;

  for (const line of rawBlock.split(/\r?\n/)) {
    const listItem = /^\s*-\s+(.+)$/.exec(line);
    if (inTagsList && listItem) {
      collectedTags.push(unquoteYamlScalar(listItem[1] ?? ''));
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) {
      inTagsList = false;
      continue;
    }
    const key = (kv[1] ?? '').toLowerCase();
    const val = (kv[2] ?? '').trim();
    if (key === 'tags') {
      if (val.length > 0) {
        collectedTags.push(...parseTagList(val));
        inTagsList = false;
      } else {
        inTagsList = true;
      }
      continue;
    }
    inTagsList = false;
    if (val.length > 0) {
      scalarMap.set(key, unquoteYamlScalar(val));
    }
  }

  const rawKind = scalarMap.get('kind');
  const parsedKind = rawKind ? DocumentKindSchema.safeParse(rawKind) : null;
  const sourceUrl = parseHttpUrl(
    scalarMap.get('source') ?? scalarMap.get('url') ?? scalarMap.get('source_url'),
  );
  const title = scalarMap.get('title')?.trim() || undefined;
  const folder = scalarMap.get('folder')?.trim() || undefined;
  const author = scalarMap.get('author')?.trim() || undefined;
  const publishedAt =
    scalarMap.get('published')?.trim() || scalarMap.get('date')?.trim() || undefined;

  return {
    fields: {
      ...(title ? { title } : {}),
      ...(parsedKind?.success ? { kind: parsedKind.data } : {}),
      ...(folder ? { folder } : {}),
      tags: dedupeTags(collectedTags),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(author ? { author } : {}),
      ...(publishedAt ? { publishedAt } : {}),
    },
    bodyMd,
  };
}

function sanitizeFolderSegment(raw: string): string | null {
  let clean = raw
    .replace(/[\p{Cc}\\:*?"<>|/]/gu, ' ')
    .normalize('NFC')
    .trim()
    .replace(/ +/g, ' ')
    .replace(/\.+$/, '')
    .trim();
  if (!clean || clean === '.' || clean === '..') {
    return null;
  }
  if (WINDOWS_RESERVED_RE.test(clean)) {
    clean = `_${clean}`;
  }
  return clean.slice(0, 64);
}

/**
 * Normalizes imported directory segments into Clipopo's 3-level FolderPath.
 * Any directory deeper than level 3 (e.g. L1/L2/L3/L4/L5) is migrated up to L1/L2/L3.
 */
export function normalizeImportedFolderSegments(rawSegments: readonly string[]): {
  readonly folderPath: string | null;
  readonly flattened: boolean;
} {
  const sanitized: string[] = [];
  for (const raw of rawSegments) {
    const clean = sanitizeFolderSegment(raw);
    if (clean) {
      sanitized.push(clean);
    }
  }
  if (sanitized.length === 0) {
    return { folderPath: null, flattened: false };
  }
  const flattened = sanitized.length > MAX_FOLDER_DEPTH;
  const clamped = sanitized.slice(0, MAX_FOLDER_DEPTH);
  return {
    folderPath: FolderPathSchema.parse(clamped.join('/')),
    flattened,
  };
}

export function deriveFallbackTitle(bodyMd: string, fileStem: string): string {
  const headingMatch = /^#\s+([^\r\n]+)$/m.exec(bodyMd);
  if (headingMatch?.[1]) {
    const heading = headingMatch[1].replace(/\s*#+\s*$/, '').trim();
    if (heading.length > 0) {
      return heading.slice(0, 500);
    }
  }
  // Strip Notion's trailing 32-hex ID suffix (e.g. "My Note 0123456789abcdef0123456789abcdef")
  const withoutNotionId = fileStem.replace(/\s+[0-9a-f]{32}$/i, '').trim();
  const cleaned = withoutNotionId.replace(/[-_]+/g, ' ').trim();
  return (cleaned || fileStem || 'Untitled').slice(0, 500);
}
