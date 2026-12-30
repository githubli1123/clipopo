import { type JSX, type ReactNode } from 'react';
import styles from './Overlays.module.css';

function openDialog(dialog: HTMLDialogElement | null) {
  if (!dialog) return;
  const previous = document.activeElement;
  dialog.showModal();
  dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus({ preventScroll: true });
  return () => {
    dialog.close();
    if (
      previous instanceof HTMLElement &&
      previous.isConnected &&
      (document.activeElement === document.body || dialog.contains(document.activeElement))
    )
      previous.focus({ preventScroll: true });
  };
}

interface DialogProps {
  label: string;
  onClose: () => void;
  children: ReactNode;
  toast?: ReactNode;
  layout?: 'default' | 'settings';
}

export function Dialog({
  label,
  onClose,
  toast,
  children,
  layout = 'default',
}: DialogProps): JSX.Element {
  return (
    <dialog
      ref={openDialog}
      aria-label={label}
      className={styles.backdrop}
      data-layout={layout}
      onCancel={(event) => {
        event.stopPropagation();
        event.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {layout === 'settings' ? children : <div className={styles.card}>{children}</div>}
      {toast}
    </dialog>
  );
}
