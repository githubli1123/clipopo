import { useEffect, useState } from 'react';
import type { DesktopDocSummaryDto } from '../../../shared/ipc.js';
import { excerptFromMarkdown } from './useWorkspaceEffects.js';

interface Preview {
  id: string;
  updatedAt: string;
  excerpt: string | undefined;
}

export function useDocPreview(
  { id, updatedAt }: DesktopDocSummaryDto,
  open: boolean,
  active: boolean,
  activeExcerpt?: string,
): string | undefined {
  // Cache only this row's short excerpt. Never retain the full document or share it across lists.
  const [preview, setPreview] = useState<Preview | null>(null);
  const cached = preview?.id === id && preview.updatedAt === updatedAt ? preview : null;
  useEffect(() => {
    const bridge = window.clipopoBridge;
    if (!open || active || cached || !bridge) return;
    let cancelled = false;
    void bridge
      .getDoc(id)
      .then((res) => {
        if (cancelled || !res.ok || res.value?.id !== id) return;
        setPreview({ id, updatedAt, excerpt: excerptFromMarkdown(res.value.contentMd) });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [active, cached, id, open, updatedAt]);
  return active ? activeExcerpt : cached?.excerpt;
}
