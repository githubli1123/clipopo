import type { JSX } from 'react';
import { Button } from '../ui/index.js';
import styles from './SettingsShared.module.css';

interface ApiKeyFieldProps {
  readonly value: string;
  readonly hasSavedKey: boolean;
  readonly clearFlag: boolean;
  readonly placeholder: string;
  readonly onChange: (value: string) => void;
  readonly onToggleClear: () => void;
}

export function ApiKeyField({
  value,
  hasSavedKey,
  clearFlag,
  placeholder,
  onChange,
  onToggleClear,
}: ApiKeyFieldProps): JSX.Element {
  return (
    <label className={styles.field}>
      <span>API Key</span>
      <div className={styles.inlineRow}>
        <input
          className={`${styles.input} ${styles.inputGrow}`}
          type="password"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={hasSavedKey && !clearFlag ? '已加密保存（留空保持不变）' : placeholder}
        />
        {hasSavedKey && (
          <Button onClick={onToggleClear}>{clearFlag ? '撤销清除' : '清除密钥'}</Button>
        )}
      </div>
    </label>
  );
}

export function ConnectionTestNotice({
  result,
}: {
  readonly result:
    { readonly ok: boolean; readonly message: string; readonly latencyMs: number } | undefined;
}): JSX.Element | null {
  if (!result) return null;
  return (
    <div className={styles.notice} data-tone={result.ok ? 'success' : 'danger'} role="status">
      {result.message}
      {result.ok ? ` · ${String(result.latencyMs)}ms` : ''}
    </div>
  );
}
