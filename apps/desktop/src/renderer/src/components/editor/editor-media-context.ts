import type { MediaAsset } from '@clipopo/shared';
import { createContext, useContext } from 'react';

const EMPTY_MEDIA_MAP: ReadonlyMap<string, MediaAsset> = new Map();

export const EditorMediaContext = createContext<ReadonlyMap<string, MediaAsset>>(EMPTY_MEDIA_MAP);

export function useEditorMediaMap(): ReadonlyMap<string, MediaAsset> {
  return useContext(EditorMediaContext);
}
