import { MarkdownManager } from '@tiptap/markdown';
import {
  Fragment,
  Mark,
  type ContentMatch,
  type Node as ProseMirrorNode,
  type NodeType,
  type Schema,
} from '@tiptap/pm/model';
import { getSchema, type AnyExtension, type Editor, type JSONContent } from '@tiptap/react';
import { CLIPOPO_MARKED_OPTIONS } from './extensions.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeMarks(
  rawMarks: JSONContent['marks'],
  parentType: NodeType | null,
  schema: Schema,
): readonly Mark[] {
  if (!Array.isArray(rawMarks) || rawMarks.length === 0) {
    return Mark.none;
  }
  let marks = Mark.none;
  for (const raw of rawMarks) {
    if (!isRecord(raw) || typeof raw['type'] !== 'string') {
      continue;
    }
    const markType = schema.marks[raw['type']];
    if (!markType || (parentType && !parentType.allowsMarkType(markType))) {
      continue;
    }
    const attrs = isRecord(raw['attrs']) ? raw['attrs'] : null;
    try {
      marks = markType.create(attrs).addToSet(marks);
    } catch {
      // Ignore marks with invalid attributes rather than poisoning the document tree.
    }
  }
  return marks;
}

function wrapChildForMatch(
  childNode: ProseMirrorNode,
  match: ContentMatch,
): ProseMirrorNode | null {
  const wrapping = match.findWrapping(childNode.type);
  if (!wrapping || wrapping.length === 0) {
    return null;
  }
  let wrapped = childNode;
  for (let i = wrapping.length - 1; i >= 0; i -= 1) {
    const wrapperType = wrapping[i];
    if (!wrapperType) {
      return null;
    }
    const allowedMarks = wrapped.marks.filter((mark) => wrapperType.allowsMarkType(mark.type));
    const created = wrapperType.createAndFill(null, Fragment.from(wrapped.mark(allowedMarks)));
    if (!created) {
      return null;
    }
    wrapped = created;
  }
  return wrapped;
}

function tryAppendChild(
  childNode: ProseMirrorNode,
  validChildren: ProseMirrorNode[],
  match: ContentMatch,
): ContentMatch | null {
  const directNext = match.matchType(childNode.type);
  if (directNext) {
    validChildren.push(childNode);
    return directNext;
  }

  const fill = match.fillBefore(Fragment.from(childNode));
  if (fill) {
    let cursor = match;
    const buffered: ProseMirrorNode[] = [];
    for (let i = 0; i < fill.childCount; i += 1) {
      const filler = fill.child(i);
      const next = cursor.matchType(filler.type);
      if (!next) {
        return null;
      }
      buffered.push(filler);
      cursor = next;
    }
    const afterChild = cursor.matchType(childNode.type);
    if (afterChild) {
      validChildren.push(...buffered, childNode);
      return afterChild;
    }
  }

  const wrapped = wrapChildForMatch(childNode, match);
  if (!wrapped) {
    return null;
  }
  const afterWrapped = match.matchType(wrapped.type);
  if (!afterWrapped) {
    return null;
  }
  validChildren.push(wrapped);
  return afterWrapped;
}

function appendRemainingChildren(
  rawChildren: readonly JSONContent[],
  nodeType: NodeType,
  schema: Schema,
): { readonly children: ProseMirrorNode[]; readonly match: ContentMatch } {
  const validChildren: ProseMirrorNode[] = [];
  let match = nodeType.contentMatch;

  for (const rawChild of rawChildren) {
    const child = buildValidNode(rawChild, schema, nodeType);
    if (!child) {
      continue;
    }
    const nextMatch = tryAppendChild(child, validChildren, match);
    if (nextMatch) {
      match = nextMatch;
      continue;
    }
    if (nodeType.inlineContent && child.textContent.length > 0) {
      const fallbackNext = tryAppendChild(schema.text(child.textContent), validChildren, match);
      if (fallbackNext) {
        match = fallbackNext;
      }
    }
  }

  return { children: validChildren, match };
}

function buildValidNode(
  json: JSONContent,
  schema: Schema,
  parentType: NodeType | null,
): ProseMirrorNode | null {
  if (!isRecord(json) || typeof json.type !== 'string') {
    return null;
  }
  if (json.type === 'text') {
    if (typeof json.text !== 'string' || json.text.length === 0) {
      return null;
    }
    const marks = sanitizeMarks(json.marks, parentType, schema);
    return schema.text(json.text, marks);
  }

  const nodeType = schema.nodes[json.type];
  if (!nodeType) {
    return null;
  }
  const marks = nodeType.isInline ? sanitizeMarks(json.marks, parentType, schema) : Mark.none;
  const attrs = isRecord(json.attrs) ? json.attrs : null;

  if (nodeType.isLeaf) {
    try {
      return nodeType.create(attrs, null, marks);
    } catch {
      return null;
    }
  }

  const rawChildren = Array.isArray(json.content) ? json.content : [];
  const { children, match } = appendRemainingChildren(rawChildren, nodeType, schema);

  if (!match.validEnd) {
    const trailing = match.fillBefore(Fragment.empty, true);
    if (trailing) {
      for (let i = 0; i < trailing.childCount; i += 1) {
        children.push(trailing.child(i));
      }
    }
  }

  try {
    return nodeType.createChecked(attrs, children, marks);
  } catch {
    return nodeType.createAndFill(attrs, null, marks);
  }
}

/**
 * Normalizes a parsed Tiptap `JSONContent` document against the active
 * ProseMirror `schema` so `doc.check()` and `doc.contentMatchAt(...)` are
 * guaranteed never to throw on malformed or edge-case Markdown inputs.
 */
export function sanitizeProseMirrorDocJson(json: JSONContent, schema: Schema): JSONContent {
  const docNode = buildValidNode(json, schema, null);
  if (docNode && docNode.type === schema.topNodeType) {
    try {
      docNode.check();
      return docNode.toJSON() as JSONContent;
    } catch {
      // Fall through to empty valid document creation below.
    }
  }
  const fallback = schema.topNodeType.createAndFill();
  return (
    (fallback?.toJSON() as JSONContent | undefined) ?? {
      type: 'doc',
      content: [{ type: 'paragraph' }],
    }
  );
}

/**
 * Explicit Markdown-to-Tiptap document parser used at document load boundaries:
 * `Markdown -> MarkdownManager.parse -> sanitizeProseMirrorDocJson -> Tiptap`.
 */
export function parseSafeMarkdownDoc(
  markdown: string,
  extensions: readonly AnyExtension[],
): JSONContent {
  const mutableExtensions = [...extensions];
  const schema = getSchema(mutableExtensions);
  const manager = new MarkdownManager({
    extensions: mutableExtensions,
    markedOptions: CLIPOPO_MARKED_OPTIONS,
  });
  return sanitizeProseMirrorDocJson(manager.parse(markdown), schema);
}

/**
 * Updates an active editor instance from a Markdown string through explicit
 * schema sanitization, without dispatching an editor `update` event.
 */
export function setSafeMarkdownContent(editor: Editor, markdown: string): void {
  const raw = editor.markdown
    ? editor.markdown.parse(markdown)
    : ({ type: 'doc', content: [{ type: 'paragraph' }] } satisfies JSONContent);
  const safeDoc = sanitizeProseMirrorDocJson(raw, editor.schema);
  editor.commands.setContent(safeDoc, { emitUpdate: false });
}
