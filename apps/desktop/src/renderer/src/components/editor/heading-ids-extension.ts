import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { Extension } from '@tiptap/react';

const HEADING_IDS_KEY = new PluginKey('headingIds');

function buildHeadingDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  let index = 0;

  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      const level = Number(node.attrs['level'] ?? 0);
      if (level >= 1 && level <= 3) {
        decorations.push(Decoration.node(pos, pos + node.nodeSize, { id: `heading-${index++}` }));
      }
      return false;
    }
    return true;
  });

  return DecorationSet.create(doc, decorations);
}

export const HeadingIdsExtension = Extension.create({
  name: 'headingIds',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: HEADING_IDS_KEY,
        state: {
          init(_config, instance) {
            return buildHeadingDecorations(instance.doc);
          },
          apply(tr, oldSet) {
            return tr.docChanged ? buildHeadingDecorations(tr.doc) : oldSet;
          },
        },
        props: {
          decorations(state) {
            return HEADING_IDS_KEY.getState(state) as DecorationSet | undefined;
          },
        },
      }),
    ];
  },
});
