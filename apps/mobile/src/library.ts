import {
  FolderPathSchema,
  PatchDocumentMetadataRequestSchema,
  recycleBinExpiresAt,
  type CloudDocument,
  type PatchDocumentMetadataRequest,
} from '@clipopo/shared';

export function organize(
  doc: CloudDocument,
  folder: string,
  tags: string,
): PatchDocumentMetadataRequest {
  const path = folder.trim() ? FolderPathSchema.safeParse(folder) : null;
  if (path && !path.success) throw new Error('目录最多三层，请用 / 分隔有效名称');
  const next = path?.data ?? null;
  const values = [
    ...new Set(
      tags
        .split(/[,，\n]/)
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ];
  const patch = PatchDocumentMetadataRequestSchema.safeParse({
    ...(next !== (doc.folderPath ?? null) ? { folderPath: next } : {}),
    ...(JSON.stringify(values) !== JSON.stringify(doc.tags) ? { tags: values } : {}),
  });
  if (!patch.success) throw new Error('最多 50 个标签，每个标签限 64 个字符');
  return patch.data;
}

export function libraryRows(
  docs: Iterable<CloudDocument>,
  trash: boolean,
  query: string,
  now = Date.now(),
) {
  const term = query.trim().toLowerCase();
  return Array.from(docs)
    .filter((doc) => {
      if (trash !== Boolean(doc.deletedAt)) return false;
      const expires = recycleBinExpiresAt(doc.deletedAt);
      if (expires && Date.parse(expires) <= now) return false;
      return (
        !term ||
        [doc.title, doc.folderPath, doc.sourceUrl, doc.author, ...doc.tags, doc.contentMd].some(
          (field) => field?.toLowerCase().includes(term),
        )
      );
    })
    .sort((a, b) => b.syncSeq - a.syncSeq);
}
