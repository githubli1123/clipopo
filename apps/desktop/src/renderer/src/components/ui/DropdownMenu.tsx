import * as Context from '@radix-ui/react-context-menu';
import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { CheckIcon, DotsThreeIcon, type Icon as UIIcon } from '@phosphor-icons/react';
import { useMenuEntry } from '../../hooks/useMenuEntry.js';
import { useRef, useState, type JSX, type ReactElement } from 'react';
import { IconButton } from './Controls.js';
import styles from './Overlays.module.css';

export interface MenuAction {
  label: string;
  icon: UIIcon;
  onSelect: () => void;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
}

interface MenuProps {
  label: string;
  groups: readonly (readonly MenuAction[])[];
  onOpenChange?: (open: boolean) => void;
}

function MenuItems({
  groups,
  primitive: Menu,
}: Pick<MenuProps, 'groups'> & {
  primitive: typeof Context | typeof Dropdown;
}): JSX.Element {
  return (
    <>
      {groups
        .filter((group) => group.length)
        .map((group, i) => (
          <Menu.Group key={i}>
            {i > 0 && <Menu.Separator className={styles.divider} />}
            {group.map(({ label, icon: Icon, onSelect, checked, disabled, danger }) => {
              const content = (
                <>
                  <Icon size={16} aria-hidden="true" />
                  <span>{label}</span>
                </>
              );
              const props = { disabled, onSelect, 'data-danger': danger, textValue: label };
              return checked === undefined ? (
                <Menu.Item {...props} key={label} asChild>
                  <button type="button" disabled={disabled}>
                    {content}
                  </button>
                </Menu.Item>
              ) : (
                <Menu.CheckboxItem {...props} key={label} checked={checked} asChild>
                  <button type="button" disabled={disabled}>
                    {content}
                    <Menu.ItemIndicator>
                      <CheckIcon size={16} aria-hidden="true" />
                    </Menu.ItemIndicator>
                  </button>
                </Menu.CheckboxItem>
              );
            })}
          </Menu.Group>
        ))}
    </>
  );
}

export function ContextMenu({
  label,
  groups,
  onOpenChange,
  children,
}: MenuProps & { children: ReactElement }): JSX.Element {
  const anchor = useRef<HTMLDivElement>(null);
  return (
    <Context.Root modal={false} onOpenChange={onOpenChange}>
      <Context.Trigger asChild ref={anchor}>
        {children}
      </Context.Trigger>
      <Context.Portal>
        <Context.Content
          className={styles.menu}
          aria-label={label}
          collisionPadding={8}
          loop
          onEscapeKeyDown={() =>
            anchor.current?.querySelector('button')?.focus({ preventScroll: true })
          }
        >
          <MenuItems groups={groups} primitive={Context} />
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}

interface SurfaceProps extends Pick<MenuProps, 'label' | 'groups'> {
  side: 'bottom' | 'right';
  enterLast: boolean;
  onTab: () => void;
}

// Inside Portal so the focus scope and its items have mounted before keyboard entry.
function MenuSurface({ side, enterLast, label, groups, onTab }: SurfaceProps) {
  const panel = useMenuEntry(enterLast);
  return (
    <Dropdown.Content
      className={styles.menu}
      ref={panel}
      aria-label={label}
      side={side}
      align={side === 'right' ? 'start' : 'end'}
      sideOffset={side === 'right' ? 12 : 6}
      collisionPadding={8}
      loop
      onKeyDown={(event) => {
        if (event.key === 'Tab') onTab();
      }}
    >
      <MenuItems groups={groups} primitive={Dropdown} />
    </Dropdown.Content>
  );
}

export function DropdownMenu({
  label,
  groups,
  icon = DotsThreeIcon,
  side = 'bottom',
  onOpenChange,
}: MenuProps & {
  icon?: UIIcon;
  side?: 'bottom' | 'right';
}): JSX.Element {
  const [entry, setEntry] = useState<'first' | 'last' | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  function change(next: boolean, edge: 'first' | 'last' = 'first') {
    if (next)
      setContainer(trigger.current?.closest<HTMLElement>('dialog, [data-overlay-root]') ?? null);
    setEntry(next ? edge : null);
    onOpenChange?.(next);
  }
  return (
    <Dropdown.Root modal={false} open={entry !== null} onOpenChange={change}>
      <Dropdown.Trigger
        asChild
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            event.preventDefault();
            return;
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault();
            change(true, 'last');
          }
        }}
        onClick={(event) => {
          if (event.detail === 0 && !entry) change(true);
        }}
      >
        <IconButton ref={trigger} icon={icon} label={label} />
      </Dropdown.Trigger>
      <Dropdown.Portal container={container}>
        <MenuSurface
          side={side}
          enterLast={entry === 'last'}
          label={label}
          groups={groups}
          onTab={() => {
            change(false);
            trigger.current?.focus();
          }}
        />
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
