// Keep the panel next to its trigger in the DOM (including inside a modal).
// Chromium's top layer handles clipping, while the visible space determines placement.
export function positionPanel(anchor: HTMLElement, panel: HTMLElement, align: 'center' | 'end') {
  const edge = 8;
  const gap = 6;
  const rect = anchor.getBoundingClientRect();
  panel.style.maxHeight = '';
  const { offsetWidth: width, offsetHeight: height } = panel;
  const left = align === 'end' ? rect.right - width : rect.left + (rect.width - width) / 2;
  const below = window.innerHeight - rect.bottom - gap - edge;
  const above = rect.top - gap - edge;
  const flipped = below < height && above > below;
  panel.style.left = Math.round(Math.max(edge, Math.min(left, innerWidth - width - edge))) + 'px';
  panel.style.maxHeight = Math.max(0, flipped ? above : below) + 'px';
  panel.style.top =
    Math.round(flipped ? Math.max(edge, above + edge - height) : rect.bottom + gap) + 'px';
}
