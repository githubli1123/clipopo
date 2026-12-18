import DOMPurify from 'dompurify';
import type Mermaid from 'mermaid';
import { useEffect, useId, useState } from 'react';

export interface MermaidSvgState {
  readonly svg: string | null;
  readonly error: string | null;
  readonly rendering: boolean;
}

function readDocumentMermaidTheme(): 'dark' | 'default' {
  if (typeof document === 'undefined') {
    return 'default';
  }
  return document.documentElement.dataset['theme'] === 'dark' ? 'dark' : 'default';
}

/**
 * 全模块串行渲染队列：mermaid.initialize 是全局副作用，并发渲染会产生
 * id 冲突与主题竞态，所有渲染（含多图同屏）按队列逐个执行。
 */
let mermaidModuleRef: Promise<typeof Mermaid> | null = null;
let renderQueue: Promise<unknown> = Promise.resolve();

function loadMermaid(): Promise<typeof Mermaid> {
  if (!mermaidModuleRef) {
    mermaidModuleRef = import('mermaid').then((mod) => mod.default);
  }
  return mermaidModuleRef;
}

export function sanitizeMermaidSvg(svg: string): string {
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ['foreignObject'],
    ADD_ATTR: ['justify', 'overflow'],
  });
}

export function useMermaidSvg(code: string): MermaidSvgState {
  const rawId = useId();
  const baseId = `clipopo-mermaid-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [theme, setTheme] = useState<'dark' | 'default'>(readDocumentMermaidTheme);
  const [state, setState] = useState<MermaidSvgState>({
    svg: null,
    error: null,
    rendering: false,
  });

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      return undefined;
    }
    const observer = new MutationObserver(() => {
      setTheme(readDocumentMermaidTheme());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const trimmed = code.trim();
    if (!trimmed) {
      setState({ svg: null, error: null, rendering: false });
      return undefined;
    }
    if (typeof document === 'undefined') {
      return undefined;
    }

    let cancelled = false;
    setState((prev) => ({ ...prev, rendering: true }));

    const timer = window.setTimeout(() => {
      const task = async (): Promise<void> => {
        const mermaid = await loadMermaid();
        if (cancelled) return;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme,
        });
        const valid = await mermaid.parse(trimmed, { suppressErrors: true });
        if (!valid) {
          if (!cancelled) {
            setState({ svg: null, error: 'Mermaid 语法无效，请检查图表定义', rendering: false });
          }
          return;
        }
        const renderId = `${baseId}-${String(Date.now())}`;
        const rendered = await mermaid.render(renderId, trimmed);
        if (!cancelled) {
          setState({ svg: sanitizeMermaidSvg(rendered.svg), error: null, rendering: false });
        }
      };
      const guarded = async (): Promise<void> => {
        try {
          await task();
        } catch (err: unknown) {
          if (!cancelled) {
            const msg = err instanceof Error ? err.message : 'Mermaid 渲染失败';
            setState({ svg: null, error: msg, rendering: false });
          }
        }
      };
      renderQueue = renderQueue.then(guarded);
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [baseId, code, theme]);

  return state;
}
