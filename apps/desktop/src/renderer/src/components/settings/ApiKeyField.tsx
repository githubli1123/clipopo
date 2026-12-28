import type { JSX } from 'react';
import { Button } from '../ui/index.js';
import styles from './SettingsShared.module.css';

export interface ApiKeyDraft {
  readonly value: string;
  readonly clear: boolean;
  readonly restore: boolean;
}

export const EMPTY_KEY_DRAFT: ApiKeyDraft = { value: '', clear: false, restore: false };

export function isKeyDraftDirty(draft: ApiKeyDraft): boolean {
  return draft.value.length > 0 || draft.clear || draft.restore;
}

export function buildKeyDraftPatch(draft: ApiKeyDraft): {
  readonly apiKey?: string;
  readonly clearApiKey?: boolean;
  readonly restoreDefault?: boolean;
} {
  return {
    ...(draft.value.trim() ? { apiKey: draft.value.trim() } : {}),
    ...(draft.clear ? { clearApiKey: true } : {}),
    ...(draft.restore ? { restoreDefault: true } : {}),
  };
}

interface ApiKeyFieldProps {
  readonly draft: ApiKeyDraft;
  readonly hasSavedKey: boolean;
  readonly usingBuiltInKey?: boolean;
  readonly placeholder: string;
  readonly onChange: (next: ApiKeyDraft) => void;
}

export function ApiKeyField({
  draft,
  hasSavedKey,
  usingBuiltInKey = false,
  placeholder,
  onChange,
}: ApiKeyFieldProps): JSX.Element {
  const inputPlaceholder = draft.restore
    ? '保存后将恢复内置百炼默认配置与密钥'
    : usingBuiltInKey && !draft.clear
      ? '已启用内置默认密钥（输入自定义密钥可替换）'
      : hasSavedKey && !draft.clear
        ? '已加密保存（留空保持不变）'
        : placeholder;
  const showRestore = !usingBuiltInKey || draft.clear;
  return (
    <label className={styles.field}>
      <span>API Key</span>
      <div className={styles.inlineRow}>
        <input
          className={`${styles.input} ${styles.inputGrow}`}
          type="password"
          value={draft.value}
          onChange={(e) => onChange({ value: e.target.value, clear: false, restore: false })}
          placeholder={inputPlaceholder}
        />
        {hasSavedKey && !draft.restore && (
          <Button onClick={() => onChange({ value: '', clear: !draft.clear, restore: false })}>
            {draft.clear ? '撤销清除' : '清除密钥'}
          </Button>
        )}
        {showRestore && (
          <Button onClick={() => onChange({ value: '', clear: false, restore: !draft.restore })}>
            {draft.restore ? '撤销恢复' : '恢复默认'}
          </Button>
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
