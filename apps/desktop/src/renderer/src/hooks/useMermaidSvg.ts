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
      void (async () => {
        try {
          const { default: mermaid } = await import('mermaid');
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
            setState({ svg: rendered.svg, error: null, rendering: false });
          }
        } catch (err: unknown) {
          if (!cancelled) {
            const msg = err instanceof Error ? err.message : 'Mermaid 渲染失败';
            setState({ svg: null, error: msg, rendering: false });
          }
        }
      })();
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [baseId, code, theme]);

  return state;
}
