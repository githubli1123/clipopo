import type { Editor } from '@tiptap/react';
import {
  filterSlashCommands,
  type SlashCommandItem,
  type SlashMenuState,
} from './EditorSlashMenu.js';

export const INITIAL_SLASH_STATE: SlashMenuState = {
  open: false,
  query: '',
  selectedIndex: 0,
  top: 0,
  left: 0,
  range: null,
};

const SLASH_TRIGGER_RE = /(?:^|\s)\/([^\s/]*)$/;

export function detectSlashMenu(editor: Editor): SlashMenuState {
  if (!editor.isEditable || editor.isActive('codeBlock')) {
    return INITIAL_SLASH_STATE;
  }
  const { selection } = editor.state;
  if (!selection.empty) {
    return INITIAL_SLASH_STATE;
  }
  const { $from } = selection;
  const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
  const match = SLASH_TRIGGER_RE.exec(textBefore);
  if (!match) {
    return INITIAL_SLASH_STATE;
  }
  const query = match[1] ?? '';
  const items = filterSlashCommands(query);
  if (items.length === 0) {
    return INITIAL_SLASH_STATE;
  }
  const coords = editor.view.coordsAtPos($from.pos);
  const maxLeft = Math.max(16, window.innerWidth - 248);
  const height = Math.min(300, items.length * 32 + 8, window.innerHeight - 32);
  const below = coords.bottom + 6;
  const top =
    below + height <= window.innerHeight - 16 ? below : Math.max(16, coords.top - height - 6);
  return {
    open: true,
    query,
    selectedIndex: 0,
    top,
    left: Math.max(16, Math.min(coords.left, maxLeft)),
    range: { from: $from.pos - query.length - 1, to: $from.pos },
  };
}

export function extractImageFiles(list: FileList | null | undefined): File[] {
  if (!list || list.length === 0) {
    return [];
  }
  return Array.from(list).filter((file) => file.type.startsWith('image/'));
}

export function handleSlashMenuKeyDown(params: {
  readonly event: KeyboardEvent;
  readonly slashState: SlashMenuState;
  readonly items: readonly SlashCommandItem[];
  readonly setSlashState: (updater: (prev: SlashMenuState) => SlashMenuState) => void;
  readonly onExecute: (item: SlashCommandItem) => void;
}): boolean {
  const { event, slashState, items, setSlashState, onExecute } = params;
  if (event.isComposing || !slashState.open || items.length === 0) {
    return false;
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    setSlashState((prev) => ({
      ...prev,
      selectedIndex: (prev.selectedIndex + 1) % items.length,
    }));
    return true;
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    setSlashState((prev) => ({
      ...prev,
      selectedIndex: (prev.selectedIndex - 1 + items.length) % items.length,
    }));
    return true;
  }
  if (event.key === 'Enter') {
    const chosen = items[slashState.selectedIndex] ?? items[0];
    if (chosen) {
      event.preventDefault();
      onExecute(chosen);
      return true;
    }
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    setSlashState(() => INITIAL_SLASH_STATE);
    return true;
  }
  return false;
}
