// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ResizeHandle } from './ResizeHandle.js';

it('resizes the right pane from the gap and respects the available space on every input path', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const change = vi.fn();
  const initialCursor = document.body.style.cursor;
  const initialSelection = document.body.style.userSelect;
  try {
    act(() =>
      root.render(
        <ResizeHandle
          side="right"
          label="调整信息面板宽度"
          value={250}
          min={240}
          max={264}
          defaultValue={280}
          onChange={change}
        />,
      ),
    );
    const handle = host.querySelector<HTMLDivElement>('[role="separator"]')!;
    expect(handle.dataset.side).toBe('right');
    expect(handle.getAttribute('aria-valuemax')).toBe('264');
    act(() => {
      handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 100 }));
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 94 }));
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 32 }));
      window.dispatchEvent(new MouseEvent('pointercancel'));
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 110 }));
    });
    expect(change.mock.calls).toEqual([[256], [264]]);
    expect(document.body.style.cursor).toBe(initialCursor);
    expect(document.body.style.userSelect).toBe(initialSelection);
    change.mockClear();
    act(() => {
      for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) {
        handle.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key }));
      }
      handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(change.mock.calls).toEqual([[260], [240], [240], [264], [264]]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
