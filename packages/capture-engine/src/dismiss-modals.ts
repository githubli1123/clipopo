import type { SiteSpec } from '@clipopo/shared';

export interface DismissModalConfig {
  readonly closeSelectors: readonly string[];
  readonly containerSelectors: readonly string[];
}

export function runDismissSoftModals(doc: Document, config: DismissModalConfig): number {
  let dismissed = 0;
  for (const sel of config.closeSelectors) {
    try {
      for (const el of Array.from(doc.querySelectorAll(sel))) {
        const clickable = el as { click?: () => void };
        if (typeof clickable.click === 'function') {
          clickable.click();
          dismissed++;
        }
      }
    } catch {
      // Ignore selector error
    }
  }

  for (const sel of config.containerSelectors) {
    try {
      for (const el of Array.from(doc.querySelectorAll(sel))) {
        el.remove();
        dismissed++;
      }
    } catch {
      // Ignore selector error
    }
  }

  const body = doc.body as { style?: { overflow?: string } } | null;
  if (body?.style && body.style.overflow === 'hidden') {
    body.style.overflow = '';
  }
  return dismissed;
}

export function buildDismissModalScript(spec: SiteSpec): string {
  const config: DismissModalConfig = {
    closeSelectors: spec.gates?.softModalCloseSelectors ?? [],
    containerSelectors: spec.gates?.softModalContainerSelectors ?? [],
  };
  return `(${runDismissSoftModals.toString()})(document, ${JSON.stringify(config)})`;
}
