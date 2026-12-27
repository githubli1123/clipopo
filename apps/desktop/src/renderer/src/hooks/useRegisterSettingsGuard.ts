import { useEffect, type RefObject } from 'react';
import type { SettingsDirtyGuard } from '../components/settings/settings-draft.js';

export function useRegisterSettingsGuard(
  ref: RefObject<SettingsDirtyGuard | null> | undefined,
  guard: SettingsDirtyGuard | null,
): void {
  useEffect(() => {
    if (!ref) return undefined;
    ref.current = guard;
    return () => {
      if (ref.current === guard) {
        ref.current = null;
      }
    };
  }, [ref, guard]);
}
