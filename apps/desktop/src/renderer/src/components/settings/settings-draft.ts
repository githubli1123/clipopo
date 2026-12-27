export interface SettingsDirtyGuard {
  readonly isDirty: () => boolean;
  readonly save: () => Promise<boolean>;
  readonly discard: () => void;
}
