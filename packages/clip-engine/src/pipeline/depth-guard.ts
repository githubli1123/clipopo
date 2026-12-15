function unwrapElement(el: Element): void {
  const parent = el.parentNode;
  if (!parent) {
    return;
  }
  while (el.firstChild) {
    parent.insertBefore(el.firstChild, el);
  }
  parent.removeChild(el);
}

function clampBlockquotes(root: Element, maxDepth: number): void {
  const quotes = Array.from(root.querySelectorAll('blockquote')).reverse();
  for (const quote of quotes) {
    let depth = 0;
    let cur: Element | null = quote.parentElement;
    while (cur && cur !== root) {
      if (cur.tagName.toUpperCase() === 'BLOCKQUOTE') {
        depth++;
      }
      cur = cur.parentElement;
    }
    if (depth >= maxDepth) {
      unwrapElement(quote);
    }
  }
}

function listDepth(listEl: Element, root: Element): number {
  let depth = 0;
  let cur: Element | null = listEl.parentElement;
  while (cur && cur !== root) {
    const tag = cur.tagName.toUpperCase();
    if (tag === 'UL' || tag === 'OL') {
      depth++;
    }
    cur = cur.parentElement;
  }
  return depth;
}

function clampLists(root: Element, maxDepth: number): void {
  const lists = Array.from(root.querySelectorAll('ul, ol')).reverse();
  for (const list of lists) {
    if (listDepth(list, root) < maxDepth) {
      continue;
    }
    const parentLi = list.closest('li');
    const parentList = parentLi?.parentElement;
    if (!parentLi || !parentList) {
      unwrapElement(list);
      continue;
    }
    const innerItems = Array.from(list.children).filter(
      (child) => child.tagName.toUpperCase() === 'LI',
    );
    let anchor: Element = parentLi;
    for (const item of innerItems) {
      parentList.insertBefore(item, anchor.nextSibling);
      anchor = item;
    }
    list.remove();
  }
}

export function clampNestingDepth(root: Element, maxDepth = 4): void {
  if (maxDepth < 1) {
    return;
  }
  clampBlockquotes(root, maxDepth);
  clampLists(root, maxDepth);
}
