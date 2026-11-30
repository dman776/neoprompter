import type { ReactNode } from 'react';

interface PanelProps {
  /** Section header; omitted for a bare panel. */
  title?: string;
  /** Small text at the right of the header. */
  meta?: string;
  className?: string;
  /** Becomes `data-testid`, for tests. */
  testId?: string;
  children?: ReactNode;
}

export function Panel({ title, meta, className, testId, children }: PanelProps) {
  return (
    <section className={['np-panel', className].filter(Boolean).join(' ')} data-testid={testId}>
      {title && (
        <h4>
          <span>{title}</span>
          {meta && <span>{meta}</span>}
        </h4>
      )}
      {children}
    </section>
  );
}
