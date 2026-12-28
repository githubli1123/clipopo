import { SpinnerGapIcon, WarningCircleIcon, type Icon as UIIcon } from '@phosphor-icons/react';
import { useId, type ComponentProps, type JSX, type ReactNode } from 'react';
import { Tooltip } from './Tooltip.js';
import styles from './Controls.module.css';

interface ButtonProps extends ComponentProps<'button'> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  busy?: boolean;
  icon?: UIIcon;
}

export function Button({
  variant = 'secondary',
  icon: Icon,
  busy = false,
  children,
  disabled,
  className = '',
  ...props
}: ButtonProps): JSX.Element {
  return (
    <button
      type="button"
      {...props}
      className={`${styles.button} ${className}`}
      data-variant={variant}
      aria-busy={busy || undefined}
      disabled={busy || disabled}
    >
      <span className={styles.content}>
        {Icon && <Icon size={16} aria-hidden="true" />}
        {children}
      </span>
      {busy && <SpinnerGapIcon size={16} className={styles.loader} aria-hidden="true" />}
    </button>
  );
}

interface IconButtonProps extends Omit<ComponentProps<'button'>, 'children' | 'title'> {
  label: string;
  icon: UIIcon;
  size?: 'small' | 'normal' | 'large';
  shortcut?: string;
  panel?: 'left' | 'right';
}

export function IconButton({
  label,
  icon: Icon,
  shortcut,
  panel,
  className = '',
  size = 'normal',
  ...props
}: IconButtonProps): JSX.Element {
  return (
    <button
      type="button"
      {...props}
      className={`${styles.icon} ${className}`}
      data-size={size}
      data-panel={panel}
      aria-label={label}
    >
      <Icon
        mirrored={panel === 'right'}
        weight={panel && props['aria-pressed'] === true ? 'fill' : 'regular'}
        size={size === 'small' ? 14 : size === 'large' ? 18 : 16}
        aria-hidden="true"
      />
      {!props.disabled && !props['aria-expanded'] && <Tooltip label={label} shortcut={shortcut} />}
    </button>
  );
}

interface FieldProps {
  label: string;
  hint?: ReactNode;
  error?: string | null;
}

function Field({
  label,
  hint,
  error,
  children,
}: FieldProps & {
  children: (props: {
    id: string;
    'aria-invalid': boolean;
    'aria-describedby'?: string;
  }) => ReactNode;
}): JSX.Element {
  const description = useId();
  const id = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        'aria-invalid': !!error,
        'aria-describedby': error || hint ? description : undefined,
      })}
      {error ? (
        <div className={styles.error} id={description} role="alert">
          <WarningCircleIcon size={14} aria-hidden="true" />
          {error}
        </div>
      ) : hint ? (
        <div className={styles.hint} id={description}>
          {hint}
        </div>
      ) : null}
    </div>
  );
}

export function Input({
  label,
  hint,
  error,
  className = '',
  ...props
}: FieldProps & Omit<ComponentProps<'input'>, 'id'>): JSX.Element {
  return (
    <Field label={label} hint={hint} error={error}>
      {(field) => <input {...props} {...field} className={`${styles.input} ${className}`} />}
    </Field>
  );
}

export function TextArea({
  label,
  hint,
  error,
  className = '',
  ...props
}: FieldProps & Omit<ComponentProps<'textarea'>, 'id'>): JSX.Element {
  return (
    <Field label={label} hint={hint} error={error}>
      {(field) => <textarea {...props} {...field} className={`${styles.input} ${className}`} />}
    </Field>
  );
}

export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
  stretch,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  stretch?: boolean;
}): JSX.Element {
  const id = useId();
  return (
    <div className={styles.segments} data-stretch={stretch} role="radiogroup" aria-label={label}>
      {options.map(([key, title]) => (
        <label key={key}>
          <input
            type="radio"
            name={id}
            value={key}
            disabled={disabled}
            checked={key === value}
            onChange={() => onChange(key)}
          />
          <span>{title}</span>
        </label>
      ))}
    </div>
  );
}

export function Switch({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}): JSX.Element {
  return (
    <button
      type="button"
      className={styles.toggle}
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}
