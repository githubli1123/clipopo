import type { Block, ListItem } from './types.js';

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'IFRAME',
  'FRAME',
  'VIDEO',
  'AUDIO',
  'CANVAS',
  'OBJECT',
  'EMBED',
  'BUTTON',
  'INPUT',
  'SELECT',
  'TEXTAREA',
  'FORM',
  'SOURCE',
  'TRACK',
  'MAP',
  'AREA',
  'PICTURE',
  'LINK',
  'META',
]);

const HEADING_TAGS: Record<string, number> = { H1: 1, H2: 2, H3: 3, H4: 4, H5: 5, H6: 6 };

const BLOCK_SELECTOR =
  'p,h1,h2,h3,h4,h5,h6,ul,ol,blockquote,pre,hr,table,img,div,section,article,main,figure,header,footer,aside,nav';

const SKIP_SCHEME_RE = /^(data:|javascript:|mailto:|tel:|about:|#)/i;

export function collapse(s: string): string {
  return s.replace(/\s+/g, ' ');
}

export function escapeInline(s: string): string {
  return s.replace(/([\\`*_[\]<>])/g, '\\$1');
}

export function normalizeContent(root: Element): Block[] {
  return walkChildren(root);
}

function walkChildren(el: Element): Block[] {
  const blocks: Block[] = [];
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === 8) {
      continue;
    }
    if (node.nodeType === 3) {
      const text = escapeInline(collapse(node.textContent ?? ''));
      if (text.trim()) {
        blocks.push({ type: 'paragraph', text });
      }
      continue;
    }
    if (node.nodeType !== 1) {
      continue;
    }
    const child = node as Element;
    const tag = (child.tagName ?? '').toUpperCase();
    if (SKIP_TAGS.has(tag)) {
      continue;
    }
    blocks.push(...walkBlock(child, tag));
  }
  return blocks;
}

function walkBlock(el: Element, tag: string): Block[] {
  const headingLevel = HEADING_TAGS[tag];
  if (headingLevel !== undefined) {
    const text = inlineSerialize(Array.from(el.childNodes)).trim();
    return text ? [{ type: 'heading', level: headingLevel, text }] : [];
  }
  switch (tag) {
    case 'P':
      return splitInline(el);
    case 'IMG': {
      const src = el.getAttribute('src') ?? '';
      return src ? [{ type: 'image', src, alt: el.getAttribute('alt') ?? undefined }] : [];
    }
    case 'UL':
    case 'OL':
      return [listBlock(el, tag === 'OL', 0)];
    case 'BLOCKQUOTE':
      return quoteBlock(el);
    case 'PRE': {
      const code = el.querySelector('code');
      const lang = code?.getAttribute('class')?.match(/(?:language|lang)-([\w+#.-]+)/i)?.[1];
      const text = (code?.textContent ?? el.textContent ?? '').replace(/\n+$/, '');
      return text ? [{ type: 'code', lang, text }] : [];
    }
    case 'HR':
      return [{ type: 'hr' }];
    case 'TABLE':
      return tableBlock(el);
    default:
      return hasBlockDescendant(el) ? walkChildren(el) : splitInline(el);
  }
}

function hasBlockDescendant(el: Element): boolean {
  try {
    return Boolean(el.querySelector(BLOCK_SELECTOR));
  } catch {
    return false;
  }
}

function splitInline(el: Element): Block[] {
  const blocks: Block[] = [];
  let buf: Node[] = [];
  const flush = (): void => {
    if (buf.length === 0) {
      return;
    }
    const text = inlineSerialize(buf).trim();
    buf = [];
    if (text) {
      blocks.push({ type: 'paragraph', text });
    }
  };
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === 1 && (node as Element).tagName?.toUpperCase() === 'IMG') {
      flush();
      const imgEl = node as Element;
      const src = imgEl.getAttribute('src') ?? '';
      if (src) {
        blocks.push({ type: 'image', src, alt: imgEl.getAttribute('alt') ?? undefined });
      }
      continue;
    }
    buf.push(node);
  }
  flush();
  return blocks;
}

function splitLiNodes(li: Element): { buf: Node[]; nested: Element[] } {
  const buf: Node[] = [];
  const nested: Element[] = [];
  for (const node of Array.from(li.childNodes)) {
    const isList =
      node.nodeType === 1 && ['UL', 'OL'].includes((node as Element).tagName?.toUpperCase() ?? '');
    if (isList) {
      nested.push(node as Element);
    } else {
      buf.push(node);
    }
  }
  return { buf, nested };
}

function listBlock(el: Element, ordered: boolean, depth: number): Extract<Block, { type: 'list' }> {
  const items: ListItem[] = [];
  for (const child of Array.from(el.children)) {
    if (child.tagName?.toUpperCase() !== 'LI') {
      continue;
    }
    const { buf, nested } = splitLiNodes(child);
    const text = inlineSerialize(buf).replace(/\s+/g, ' ').trim();
    if (text) {
      items.push({ text, depth });
    }
    for (const sub of nested) {
      items.push(...listBlock(sub, sub.tagName.toUpperCase() === 'OL', depth + 1).items);
    }
  }
  return { type: 'list', ordered, items };
}

function quoteBlock(el: Element): Block[] {
  const images: Block[] = [];
  const parts: string[] = [];
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === 1 && (child as Element).tagName?.toUpperCase() === 'IMG') {
      const imgEl = child as Element;
      const src = imgEl.getAttribute('src') ?? '';
      if (src) {
        images.push({ type: 'image', src, alt: imgEl.getAttribute('alt') ?? undefined });
      }
      continue;
    }
    const text = inlineSerialize([child])
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (text) {
      parts.push(text);
    }
  }
  const blocks: Block[] = parts.length > 0 ? [{ type: 'quote', text: parts.join('\n\n') }] : [];
  return [...blocks, ...images];
}

function extractRowCells(tr: Element): string[] {
  return Array.from(tr.children)
    .filter((c) => ['TD', 'TH'].includes(c.tagName?.toUpperCase() ?? ''))
    .map((c) => inlineSerialize(Array.from(c.childNodes)).replace(/\s+/g, ' ').trim());
}

function tableBlock(el: Element): Block[] {
  const rows = Array.from(el.querySelectorAll('tr'));
  const first = rows[0];
  if (!first) {
    return [];
  }
  const hasHeader = Boolean(first.querySelector('th'));
  const header = hasHeader ? extractRowCells(first) : [];
  const bodyRows = (hasHeader ? rows.slice(1) : rows)
    .map(extractRowCells)
    .filter((r) => r.length > 0);
  if (header.length === 0 && bodyRows.length === 0) {
    return [];
  }
  return [{ type: 'table', header, rows: bodyRows }];
}

function inlineSerialize(nodes: readonly Node[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.nodeType === 8) {
      continue;
    }
    if (node.nodeType === 3) {
      out += escapeInline(collapse(node.textContent ?? ''));
      continue;
    }
    if (node.nodeType !== 1) {
      continue;
    }
    const el = node as Element;
    const tag = (el.tagName ?? '').toUpperCase();
    if (SKIP_TAGS.has(tag)) {
      continue;
    }
    out += inlineElement(el, tag);
  }
  return out;
}

function inlineElement(el: Element, tag: string): string {
  const kids = Array.from(el.childNodes);
  const inner = (): string => inlineSerialize(kids);
  switch (tag) {
    case 'BR':
      return '  \n';
    case 'STRONG':
    case 'B': {
      const content = inner();
      return content.trim() ? `**${content}**` : '';
    }
    case 'EM':
    case 'I': {
      const content = inner();
      return content.trim() ? `*${content}*` : '';
    }
    case 'DEL':
    case 'S': {
      const content = inner();
      return content.trim() ? `~~${content}~~` : '';
    }
    case 'CODE': {
      const text = el.textContent ?? '';
      const fence = text.includes('`') ? '``' : '`';
      return `${fence}${text}${fence}`;
    }
    case 'A': {
      const href = el.getAttribute('href') ?? '';
      const text = inner().trim();
      if (!href || SKIP_SCHEME_RE.test(href)) {
        return text;
      }
      const safe = href.replace(/[()]/g, (m) => (m === '(' ? '%28' : '%29'));
      return `[${text}](${safe})`;
    }
    case 'IMG':
      return el.getAttribute('alt') ?? '';
    case 'P':
      return `${inner().trim()}\n\n`;
    case 'PRE': {
      const code = el.querySelector('code');
      const lang = code?.getAttribute('class')?.match(/(?:language|lang)-([\w+#.-]+)/i)?.[1] ?? '';
      return `\n\`\`\`${lang}\n${(code?.textContent ?? el.textContent ?? '').replace(/\n+$/, '')}\n\`\`\`\n\n`;
    }
    case 'UL':
    case 'OL':
      return `${renderListText(el, tag === 'OL', 0)}\n\n`;
    case 'HR':
      return '\n---\n\n';
    default:
      return inner();
  }
}

function renderListText(el: Element, ordered: boolean, depth: number): string {
  const lines: string[] = [];
  let index = 1;
  for (const child of Array.from(el.children)) {
    if (child.tagName?.toUpperCase() !== 'LI') {
      continue;
    }
    const { buf, nested } = splitLiNodes(child);
    const text = inlineSerialize(buf).replace(/\s+/g, ' ').trim();
    if (text) {
      lines.push(`${'  '.repeat(depth)}${ordered ? `${index}. ` : '- '}${text}`);
    }
    if (text || nested.length > 0) {
      index++;
    }
    for (const sub of nested) {
      lines.push(renderListText(sub, sub.tagName.toUpperCase() === 'OL', depth + 1));
    }
  }
  return lines.join('\n');
}
