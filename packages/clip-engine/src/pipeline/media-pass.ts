import { CAPTURE_DOM_ATTRS, parseMediaRefId, type MediaAsset } from '@clipopo/shared';
import { resolveUrl } from '../clean.js';
import type { MediaSlots } from './media-slots.js';
import { hasRealLazySource, parseDim, resolveImgSource } from './preprocess.js';

function isTrackingPixel(el: Element, width?: number, height?: number): boolean {
  if (width === undefined || height === undefined || width > 2 || height > 2) {
    return false;
  }
  return !hasRealLazySource(el);
}

function replaceWithMediaPlaceholder(
  doc: Document,
  el: Element,
  mediaId: string,
  alt: string,
): void {
  const placeholder = doc.createElement('img');
  placeholder.setAttribute('src', `media://${mediaId}`);
  placeholder.setAttribute('alt', alt);

  const parent = el.parentElement;
  if (parent?.matches('p, figure, a')) {
    el.replaceWith(placeholder);
    return;
  }
  const wrapper = doc.createElement('p');
  wrapper.appendChild(placeholder);
  el.replaceWith(wrapper);
}

export function extractAndNormalizeMedia(root: Element, baseUrl: string, slots: MediaSlots) {
  const doc = root.ownerDocument;
  const media: MediaAsset[] = [];
  const seenImageUrls = new Set<string>();
  const retained = new Set<string>();
  const nextId = (): string => `m${media.length + 1}`;

  for (const el of Array.from(root.querySelectorAll('figure[data-clipopo-slot], img, audio'))) {
    if (!root.contains(el)) continue;
    const slotId =
      el.getAttribute('data-clipopo-slot') ??
      (el.matches('img') ? parseMediaRefId(el.getAttribute('src') ?? undefined) : null);
    if (slotId) {
      const asset = slots.get(slotId);
      if (!asset || retained.has(slotId)) {
        el.remove();
        continue;
      }
      retained.add(slotId);
      const id = nextId();
      media.push({ id, ...asset });
      replaceWithMediaPlaceholder(doc, el, id, asset.alt ?? asset.title ?? 'Live Photo');
      continue;
    }

    if (el.matches('img')) {
      const width = parseDim(el.getAttribute(CAPTURE_DOM_ATTRS.width) ?? el.getAttribute('width'));
      const height = parseDim(
        el.getAttribute(CAPTURE_DOM_ATTRS.height) ?? el.getAttribute('height'),
      );
      if (isTrackingPixel(el, width, height)) {
        el.remove();
        continue;
      }
      const absUrl = resolveImgSource(el, baseUrl);
      if (!absUrl || !/^https?:/i.test(absUrl)) {
        el.remove();
        continue;
      }
      const alt = el.getAttribute('alt')?.trim() || undefined;
      el.setAttribute('src', absUrl);
      el.removeAttribute('srcset');
      const picture = el.closest('picture');
      if (picture) {
        picture.replaceWith(el);
      }

      if (!seenImageUrls.has(absUrl)) {
        seenImageUrls.add(absUrl);
        media.push({
          id: nextId(),
          kind: 'image',
          sourceUrl: absUrl,
          ...(alt ? { alt } : {}),
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
          status: 'pending',
        });
      }
      continue;
    }

    if (el.matches('audio')) {
      const rawSrc =
        el.getAttribute('src') ?? el.querySelector('source[src]')?.getAttribute('src') ?? '';
      const sourceUrl = resolveUrl(rawSrc, baseUrl);
      if (!sourceUrl || !/^https?:/i.test(sourceUrl)) {
        el.remove();
        continue;
      }
      const title = el.getAttribute('title')?.trim() || 'Audio';
      const mimeType = el.querySelector('source[src]')?.getAttribute('type')?.trim() || undefined;
      const id = nextId();
      media.push({
        id,
        kind: 'audio',
        sourceUrl,
        title,
        ...(mimeType ? { mimeType } : {}),
        blobHash: null,
        status: 'remote_only',
      });
      replaceWithMediaPlaceholder(doc, el, id, title);
    }
  }

  for (const source of Array.from(root.querySelectorAll('source'))) {
    source.remove();
  }

  return { media, retained };
}
