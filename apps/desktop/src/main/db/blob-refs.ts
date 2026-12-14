const BLOB_URI_PATTERN = /blob:\/\/(?:blob\/)?([0-9a-f]{64})/gi;

export function extractBlobHashesFromMarkdown(markdown: string): string[] {
  const hashes = new Set<string>();
  for (const match of markdown.matchAll(BLOB_URI_PATTERN)) {
    const hex = match[1]?.toLowerCase();
    if (hex) {
      hashes.add(hex);
    }
  }
  return [...hashes];
}
