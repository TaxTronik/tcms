import Link from 'next/link';
import type { ComponentProps } from 'react';

/**
 * Verweis auf die Detailseite einer Durchführung. Im historischen Stand kann eine Durchführung
 * inzwischen durch eine Neuplanung entfernt sein (`entfernt`): Dann gibt es keine Detailseite,
 * und der Tooltip nennt den Grund.
 */
export function DurchfuehrungLink({
  entfernt,
  title,
  ...rest
}: ComponentProps<typeof Link> & { entfernt: boolean }) {
  if (!entfernt) return <Link title={title} {...rest} />;
  const grund = 'nach dem Stichtag durch eine Neuplanung entfernt';
  return (
    <span
      className={rest.className}
      style={rest.style}
      title={title ? `${title} · ${grund}` : grund}
      aria-label={rest['aria-label'] && `${rest['aria-label']}, ${grund}`}
    >
      {rest.children}
    </span>
  );
}
