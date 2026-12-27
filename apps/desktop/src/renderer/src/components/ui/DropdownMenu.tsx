import { Check, MoreHorizontal, type LucideIcon } from 'lucide-react';
import type { JSX, KeyboardEvent } from 'react';
import { IconButton } from './Controls.js';
import { Popover } from './Popover.js';
import styles from './Overlays.module.css';

export interface MenuAction {
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
}

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  if (event.nativeEvent.isComposing) return;
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
  );
  const index = items.findIndex((item) => item === document.activeElement);
  let next: number;
  switch (event.key) {
    case 'ArrowDown':
      next = (index + 1) % items.length;
      break;
    case 'ArrowUp':
      next = (index + items.length - 1) % items.length;
      break;
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = items.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  items[next]?.focus();
}

export function DropdownMenu({
  label,
  groups,
  icon = MoreHorizontal,
}: {
  label: string;
  groups: readonly (readonly MenuAction[])[];
  icon?: LucideIcon;
}): JSX.Element {
  return (
    <Popover
      label={label}
      role="menu"
      trigger={(props) => <IconButton {...props} icon={icon} label={label} />}
    >
      {(close) => (
        <div className={styles.menu} onKeyDown={navigate}>
          {groups
            .filter((group) => group.length > 0)
            .map((group, i) => (
              <div key={i} role="group">
                {i > 0 && <div role="separator" className={styles.divider} />}
                {group.map(({ label: name, icon: Icon, checked, danger, disabled, onSelect }) => (
                  <button
                    key={name}
                    type="button"
                    role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                    aria-checked={checked}
                    disabled={disabled}
                    data-danger={danger}
                    tabIndex={-1}
                    onClick={() => {
                      close();
                      onSelect();
                    }}
                  >
                    <Icon size={16} strokeWidth={1.65} aria-hidden="true" />
                    <span>{name}</span>
                    {checked && <Check size={16} color="var(--accent)" aria-hidden="true" />}
                  </button>
                ))}
              </div>
            ))}
        </div>
      )}
    </Popover>
  );
}
