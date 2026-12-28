import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { MarkdownHeading } from '../markdown-codec/index.js';

interface DocScrollMemory {
  scrollTop: number;
  videoTimes: Record<string, number>;
}

interface AnchorSnapshot {
  readonly id: string;
  readonly textPrefix: string;
  readonly blockIndex: number;
  readonly offsetTop: number;
  readonly scrollRatio: number;
}

const MAX_MEMORY_DOCS = 100;
const docScrollMemory = new Map<string, DocScrollMemory>();
const BLOCK_SELECTOR =
  'h1, h2, h3, h4, p, pre, blockquote, table, li, .prose-callout, .prose-code-block';

function getOrCreateMemory(docId: string): DocScrollMemory {
  const existing = docScrollMemory.get(docId);
  if (existing) {
    docScrollMemory.delete(docId);
    docScrollMemory.set(docId, existing);
    return existing;
  }
  const created: DocScrollMemory = { scrollTop: 0, videoTimes: {} };
  docScrollMemory.set(docId, created);
  if (docScrollMemory.size > MAX_MEMORY_DOCS) {
    const oldest = docScrollMemory.keys().next().value;
    if (oldest) docScrollMemory.delete(oldest);
  }
  return created;
}

function captureAnchor(container: HTMLElement): AnchorSnapshot | null {
  const containerRect = container.getBoundingClientRect();
  const blocks = Array.from(container.querySelectorAll<HTMLElement>(BLOCK_SELECTOR));
  const maxScroll = Math.max(1, container.scrollHeight - container.clientHeight);
  const scrollRatio = container.scrollTop / maxScroll;

  for (let i = 0; i < blocks.length; i += 1) {
    const el = blocks[i];
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (rect.height === 0 && rect.width === 0) continue;
    if (rect.bottom > containerRect.top + 8) {
      return {
        id: el.id || '',
        textPrefix: (el.textContent ?? '').trim().slice(0, 48),
        blockIndex: i,
        offsetTop: rect.top - containerRect.top,
        scrollRatio,
      };
    }
  }
  return { id: '', textPrefix: '', blockIndex: -1, offsetTop: 0, scrollRatio };
}

function restoreAnchor(container: HTMLElement, anchor: AnchorSnapshot): void {
  const containerRect = container.getBoundingClientRect();
  const blocks = Array.from(container.querySelectorAll<HTMLElement>(BLOCK_SELECTOR));
  let target: HTMLElement | null = null;

  if (anchor.id) {
    target = blocks.find((el) => el.id === anchor.id) ?? null;
  }
  if (!target && anchor.textPrefix.length >= 6) {
    target =
      blocks.find((el) => (el.textContent ?? '').trim().startsWith(anchor.textPrefix)) ?? null;
  }
  if (!target && anchor.blockIndex >= 0 && anchor.blockIndex < blocks.length) {
    target = blocks[anchor.blockIndex] ?? null;
  }
  if (target) {
    const rect = target.getBoundingClientRect();
    const delta = rect.top - containerRect.top - anchor.offsetTop;
    if (Math.abs(delta) > 1) {
      container.scrollTop += delta;
    }
    return;
  }
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  container.scrollTop = Math.round(maxScroll * anchor.scrollRatio);
}

function computeActiveHeadingId(
  container: HTMLElement,
  headings: readonly MarkdownHeading[],
): string | null {
  if (headings.length === 0) return null;
  const containerTop = container.getBoundingClientRect().top;
  let active = headings[0]?.id ?? null;
  for (const h of headings) {
    const el = document.getElementById(h.id);
    if (!el) continue;
    const top = el.getBoundingClientRect().top - containerTop;
    if (top <= 96) {
      active = h.id;
    } else {
      break;
    }
  }
  return active;
}

function videoKey(video: HTMLVideoElement, index: number): string {
  return video.getAttribute('src') || video.currentSrc || `video-${String(index)}`;
}

export interface ReadingContinuityParams {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly docId: string | null;
  readonly headings: readonly MarkdownHeading[];
  readonly editMode: boolean;
  readonly sourceView: boolean;
  readonly wideMode: boolean;
}

export function useReadingContinuity(params: ReadingContinuityParams): {
  readonly activeHeadingId: string | null;
} {
  const { containerRef, docId, headings, editMode, sourceView, wideMode } = params;
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(headings[0]?.id ?? null);
  const anchorRef = useRef<AnchorSnapshot | null>(null);
  const prevLayoutKeyRef = useRef<string>(
    `${String(editMode)}:${String(sourceView)}:${String(wideMode)}`,
  );
  const headingsRef = useRef(headings);
  headingsRef.current = headings;

  // DocumentCanvas is keyed by document, so revisits also mount a fresh scroll container.
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !docId || typeof window === 'undefined') return undefined;

    const memory = getOrCreateMemory(docId);
    if (container.scrollTo) container.scrollTo({ top: memory.scrollTop, behavior: 'instant' });
    else container.scrollTop = memory.scrollTop;
    anchorRef.current = captureAnchor(container);
    setActiveHeadingId(computeActiveHeadingId(container, headingsRef.current));

    function onScroll(): void {
      if (!container || !docId) return;
      getOrCreateMemory(docId).scrollTop = container.scrollTop;
      anchorRef.current = captureAnchor(container);
      setActiveHeadingId(computeActiveHeadingId(container, headingsRef.current));
    }

    function onVideoProgress(event: Event): void {
      if (!container || !docId) return;
      const target = event.target;
      if (!(target instanceof HTMLVideoElement)) return;
      const videos = Array.from(container.querySelectorAll('video'));
      const idx = videos.indexOf(target);
      getOrCreateMemory(docId).videoTimes[videoKey(target, idx)] = target.currentTime;
    }

    function onVideoLoaded(event: Event): void {
      if (!container || !docId) return;
      const target = event.target;
      if (!(target instanceof HTMLVideoElement)) return;
      const videos = Array.from(container.querySelectorAll('video'));
      const idx = videos.indexOf(target);
      const saved = docScrollMemory.get(docId)?.videoTimes[videoKey(target, idx)];
      if (typeof saved === 'number' && saved > 0 && Number.isFinite(target.duration)) {
        target.currentTime = Math.min(saved, Math.max(0, target.duration - 0.5));
      }
    }

    container.addEventListener('scroll', onScroll, { passive: true });
    container.addEventListener('timeupdate', onVideoProgress, { capture: true });
    container.addEventListener('pause', onVideoProgress, { capture: true });
    container.addEventListener('loadedmetadata', onVideoLoaded, { capture: true });

    // Restore already-loaded video elements without calling play().
    const videos = Array.from(container.querySelectorAll('video'));
    for (let i = 0; i < videos.length; i += 1) {
      const video = videos[i];
      if (!video || video.readyState < 1) continue;
      const saved = memory.videoTimes[videoKey(video, i)];
      if (typeof saved === 'number' && saved > 0 && Number.isFinite(video.duration)) {
        video.currentTime = Math.min(saved, Math.max(0, video.duration - 0.5));
      }
    }

    return () => {
      container.removeEventListener('scroll', onScroll);
      container.removeEventListener('timeupdate', onVideoProgress, { capture: true });
      container.removeEventListener('pause', onVideoProgress, { capture: true });
      container.removeEventListener('loadedmetadata', onVideoLoaded, { capture: true });
    };
  }, [containerRef, docId]);

  // Restore visible paragraph anchor across read/edit, sourceView, and wideMode changes.
  useLayoutEffect(() => {
    const container = containerRef.current;
    const key = `${String(editMode)}:${String(sourceView)}:${String(wideMode)}`;
    if (!container || prevLayoutKeyRef.current === key || typeof window === 'undefined') {
      prevLayoutKeyRef.current = key;
      return undefined;
    }
    prevLayoutKeyRef.current = key;
    const saved = anchorRef.current;
    if (!saved) return undefined;
    const frame = window.requestAnimationFrame(() => {
      restoreAnchor(container, saved);
      setActiveHeadingId(computeActiveHeadingId(container, headingsRef.current));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [containerRef, editMode, sourceView, wideMode]);

  // Re-apply anchor if theme changes shift line wrapping or redraw charts.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof MutationObserver === 'undefined' || typeof window === 'undefined') {
      return undefined;
    }
    const observer = new MutationObserver(() => {
      const saved = anchorRef.current ?? captureAnchor(container);
      if (!saved) return;
      window.requestAnimationFrame(() => restoreAnchor(container, saved));
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, [containerRef]);

  return {
    activeHeadingId: headings.length > 0 ? (activeHeadingId ?? headings[0]?.id ?? null) : null,
  };
}

export function useAutoGrowTextarea(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [ref, value]);
}

export function useSyncedActiveHeading(
  activeHeadingId: string | null,
  onChange?: (id: string | null) => void,
): void {
  useEffect(() => {
    onChange?.(activeHeadingId);
  }, [activeHeadingId, onChange]);
}
