import { FolderPathSchema } from '@clipopo/shared';
import { CaretDownIcon, CaretRightIcon, FolderIcon, FolderPlusIcon } from '@phosphor-icons/react';
import { useState, type JSX } from 'react';
import type { DesktopDocSummaryDto } from '../../../shared/ipc.js';
import { Button, Dialog, IconButton, Input } from './ui/index.js';
import styles from './FolderNavigation.module.css';

export type MoveDoc = (id: string, folderPath: string | null) => Promise<boolean>;

interface Folder {
  readonly path: string;
  readonly label: string;
  readonly depth: number;
  count: number;
}

export function folderTree(docs: readonly DesktopDocSummaryDto[]): Folder[] {
  const folders = new Map<string, Folder>();
  for (const doc of docs) {
    if (!doc.folderPath) continue;
    let path = '';
    for (const [depth, label] of doc.folderPath.split('/').entries()) {
      path = path ? path + '/' + label : label;
      const found = folders.get(path);
      if (found) found.count++;
      else folders.set(path, { path, label, depth, count: 1 });
    }
  }
  const compare = new Intl.Collator('zh-CN', { numeric: true });
  return [...folders.values()].sort((a, b) => {
    const aa = a.path.split('/');
    const bb = b.path.split('/');
    for (const [i, part] of aa.entries()) {
      if (!bb[i]) return 1;
      const diff = compare.compare(part, bb[i]);
      if (diff) return diff;
    }
    return aa.length - bb.length;
  });
}

export function FolderNavigation({
  folders,
  filter,
  onFilter,
  onOrganize,
}: {
  folders: readonly Folder[];
  filter: string | null;
  onFilter: (path: string | null) => void;
  onOrganize?: () => void;
}): JSX.Element | null {
  const [expanded, setExpanded] = useState(true);
  if (!folders.length && !onOrganize) return null;
  const Arrow = expanded ? CaretDownIcon : CaretRightIcon;
  return (
    <nav aria-label="文件夹" className={styles.tree}>
      <div className={styles.heading}>
        <button
          type="button"
          aria-expanded={expanded}
          disabled={!folders.length}
          onClick={() => setExpanded(!expanded)}
        >
          <Arrow aria-hidden="true" size={14} />
          文件夹
        </button>
        {onOrganize && (
          <IconButton
            size="small"
            icon={FolderPlusIcon}
            label="新建文件夹或移动当前文档"
            onClick={onOrganize}
          />
        )}
      </div>
      {expanded &&
        folders.map(({ path, depth, label, count }) => (
          <button
            key={path}
            type="button"
            className={styles.row}
            data-depth={depth}
            title={path}
            aria-label={path + '，' + count + ' 篇文档'}
            aria-pressed={filter === path}
            onClick={() => onFilter(filter === path ? null : path)}
          >
            <FolderIcon
              size={16}
              aria-hidden="true"
              weight={filter === path ? 'fill' : 'regular'}
            />
            <span>{label}</span>
            <small>{count}</small>
          </button>
        ))}
    </nav>
  );
}

export function MoveDocumentDialog({
  doc,
  folders,
  onMove,
  onClose,
}: {
  doc: DesktopDocSummaryDto;
  folders: readonly Folder[];
  onMove: MoveDoc;
  onClose: () => void;
}): JSX.Element {
  const [parent, setParent] = useState(doc.folderPath ?? '');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canNest = !parent || parent.split('/').length < 3;
  const path = canNest && name.trim() ? [parent, name].filter(Boolean).join('/') : parent;
  const parsed = FolderPathSchema.nullable().safeParse(path || null);
  const invalid = (canNest && name.includes('/')) || !parsed.success;
  const unchanged = parsed.success && parsed.data === (doc.folderPath ?? null);

  async function submit() {
    if (!parsed.success || invalid || unchanged || busy) return;
    setBusy(true);
    if (await onMove(doc.id, parsed.data)) onClose();
    else {
      setBusy(false);
      setError('移动失败，请检查连接后重试。');
    }
  }

  return (
    <Dialog
      label="移动文档"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className={styles.dialog}>
        <h2>移动「{doc.title}」</h2>
        <fieldset disabled={busy}>
          <legend>选择目标文件夹</legend>
          {[{ path: '', label: '根目录', depth: 0 }, ...folders].map((folder) => (
            <label key={folder.path} data-depth={folder.depth}>
              <input
                name="destination"
                type="radio"
                checked={parent === folder.path}
                aria-label={folder.path || '根目录'}
                onChange={() => {
                  setParent(folder.path);
                  setError('');
                }}
              />
              {folder.label}
            </label>
          ))}
        </fieldset>
        {canNest ? (
          <Input
            label={parent ? '新建子文件夹（可选）' : '新建文件夹（可选）'}
            hint="输入名称即可新建并移入。文件夹最多三层，移走最后一篇文档后会自动消失。"
            disabled={busy}
            error={invalid ? '请使用有效的文件夹名称，不能含路径分隔符或保留名称。' : undefined}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setError('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submit();
            }}
          />
        ) : (
          <p>这个文件夹已在第三层，不能再建子文件夹。</p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className={styles.actions}>
          <Button onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            variant="primary"
            onClick={() => void submit()}
            busy={busy}
            disabled={invalid || unchanged}
          >
            {name.trim() && canNest ? '新建并移入' : parent ? '移动到此处' : '移到根目录'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
