import Link from 'next/link';
import type { ComponentProps } from 'react';

/**
 * Verweis auf die Detailseite einer Durchführung. Im historischen Stand kann eine Durchführung
 * inzwischen durch eine Neuplanung entfernt sein (`entfernt`): Dann gibt es keine Detailseite,
 * und der Tooltip nennt den Grund. Für Vorleseprogramme steht er als verdeckter Text im Element,
 * mit `aria-label` davor, wenn der Inhalt nur ein Zeichen ohne Text ist: Ohne Verweis hat das
 * Element keine Rolle, ein `aria-label` daran ginge verloren.
 */
export function DurchfuehrungLink({
  entfernt,
  title,
  ...rest
}: ComponentProps<typeof Link> & { entfernt: boolean }) {
  if (!entfernt) return <Link title={title} {...rest} />;
  const grund = 'nach dem Stichtag durch eine Neuplanung entfernt';
  const label = rest['aria-label'] ?? '';
  return (
    <span
      className={rest.className}
      // Bezugsrahmen des verdeckten Texts; sonst ragte er aus scrollbaren Tabellen heraus.
      style={{ position: 'relative', ...rest.style }}
      title={title ? `${title} · ${grund}` : grund}
    >
      {rest.children}
      <span className="sr-only">{`${label}, ${grund}`}</span>
    </span>
  );
}
