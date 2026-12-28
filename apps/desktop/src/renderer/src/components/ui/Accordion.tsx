import { CaretRightIcon } from '@phosphor-icons/react';
import * as Primitive from '@radix-ui/react-accordion';
import type { JSX, ReactNode } from 'react';
import styles from './Accordion.module.css';

export const Accordion = Primitive.Root;

interface AccordionSectionProps {
  readonly value: string;
  readonly title: string;
  readonly meta?: ReactNode;
  readonly action?: ReactNode;
  readonly children: ReactNode;
  readonly divider?: boolean;
}

export function AccordionSection({
  value,
  title,
  meta,
  action,
  children,
  divider,
}: AccordionSectionProps): JSX.Element {
  return (
    <Primitive.Item value={value} className={styles.item} data-divider={divider || undefined}>
      <div className={styles.row}>
        <Primitive.Header className={styles.header}>
          <Primitive.Trigger className={styles.trigger}>
            <CaretRightIcon size={14} aria-hidden="true" />
            {title}
            {meta !== undefined && meta !== null && <span className={styles.meta}>{meta}</span>}
          </Primitive.Trigger>
        </Primitive.Header>
        {action}
      </div>
      <Primitive.Content className={styles.content}>{children}</Primitive.Content>
    </Primitive.Item>
  );
}
