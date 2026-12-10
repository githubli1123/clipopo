import { extname } from 'node:path';

interface MimeMappingEntry {
  readonly ext: string;
  readonly mime: string;
  readonly extAliases?: readonly string[];
  readonly mimeAliases?: readonly string[];
}

const MIME_TABLE: readonly MimeMappingEntry[] = [
  { ext: 'png', mime: 'image/png' },
  { ext: 'jpg', mime: 'image/jpeg', extAliases: ['jpeg'], mimeAliases: ['image/jpg'] },
  { ext: 'webp', mime: 'image/webp' },
  { ext: 'gif', mime: 'image/gif' },
  { ext: 'svg', mime: 'image/svg+xml' },
  { ext: 'avif', mime: 'image/avif' },
  { ext: 'mp4', mime: 'video/mp4' },
  { ext: 'webm', mime: 'video/webm' },
  { ext: 'mov', mime: 'video/quicktime' },
  { ext: 'mkv', mime: 'video/x-matroska' },
  { ext: 'mp3', mime: 'audio/mpeg' },
  { ext: 'wav', mime: 'audio/wav', mimeAliases: ['audio/x-wav'] },
  { ext: 'm4a', mime: 'audio/mp4', mimeAliases: ['audio/x-m4a'] },
  { ext: 'ogg', mime: 'audio/ogg' },
  { ext: 'pdf', mime: 'application/pdf' },
];

const EXT_TO_MIME = new Map<string, string>();
const MIME_TO_EXT = new Map<string, string>();

for (const entry of MIME_TABLE) {
  EXT_TO_MIME.set(`.${entry.ext}`, entry.mime);
  for (const alias of entry.extAliases ?? []) {
    EXT_TO_MIME.set(`.${alias}`, entry.mime);
  }
  MIME_TO_EXT.set(entry.mime, entry.ext);
  for (const alias of entry.mimeAliases ?? []) {
    MIME_TO_EXT.set(alias, entry.ext);
  }
}

export function guessMimeFromPath(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  return EXT_TO_MIME.get(ext) ?? 'application/octet-stream';
}

export function extFromMime(mimeType: string): string {
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!normalized) {
    return 'bin';
  }
  return MIME_TO_EXT.get(normalized) ?? 'bin';
}
